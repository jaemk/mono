//! Reads of a repository over git's own protocol (version 2, over HTTP). The requests are made
//! here, from an id and a name that were checked: nothing a browser sends goes on to GitHub, and
//! `git-receive-pack`, which writes, is never asked (STRATA-10).

use axum::body::{Body, Bytes, HttpBody};
use http_body::Frame;
use std::{
    pin::Pin,
    task::{ready, Context, Poll},
    time::Duration,
};
use tokio::sync::OwnedSemaphorePermit;

use crate::{
    github::{all_of, Error},
    Resources,
};

/// Files larger than this are left out of a pack, and so of the drawing.
const LARGEST_FILE: &str = "524288";
/// The most of a pack that is passed on (STRATA-12). The page stops there too, and says why.
pub const PACK_LIMIT: usize = 100_000_000;
/// How long GitHub may take to send a pack.
const PACK_WAIT: Duration = Duration::from_secs(600);

/// A request of protocol version 2: a command, what it is asked with, and the end.
fn request(command: &str, arguments: &[&str]) -> Vec<u8> {
    let line = |text: &str| format!("{:04x}{text}\n", text.len() + 5);
    let mut request = line(&format!("command={command}"));
    request.push_str("0001");
    for argument in arguments {
        request.push_str(&line(argument));
    }
    request.push_str("0000");
    request.into_bytes()
}

async fn ask(
    state: &Resources,
    token: &str,
    repo: &str,
    request: Vec<u8>,
) -> Result<reqwest::Response, Error> {
    let url = format!("{}/{repo}.git/git-upload-pack", state.config.github_url);
    let sent = (state.http.post(url))
        .basic_auth("x-access-token", Some(token))
        .header("git-protocol", "version=2")
        .header("content-type", "application/x-git-upload-pack-request")
        .header("accept", "application/x-git-upload-pack-result")
        .timeout(PACK_WAIT)
        .body(request);
    let answer = common::trace::upstream("GitHub", sent.send()).await?;
    match answer.status().as_u16() {
        200 => Ok(answer),
        // The API was asked with the same token just before, so it is not the token.
        401 | 403 | 404 => Err(Error::NotFound),
        429 => Err(Error::RateLimited),
        status => Err(Error::Failed(format!("GitHub said {status} to git"))),
    }
}

/// The commit at the end of the default branch, and each tag's commit and name.
pub struct Refs {
    pub head: String,
    pub tags: Vec<(String, String)>,
}

pub async fn refs(state: &Resources, token: &str, repo: &str) -> Result<Refs, Error> {
    let arguments = ["peel", "ref-prefix HEAD", "ref-prefix refs/tags/"];
    let answer = ask(state, token, repo, request("ls-refs", &arguments)).await?;
    refs_in(&all_of(answer).await?)
}

/// Reads lines of `<id> <ref>[ peeled:<id>]`, each after its length in hex.
fn refs_in(mut answer: &[u8]) -> Result<Refs, Error> {
    let odd = || Error::Failed("GitHub's list of refs was not understood".into());
    let mut head = None;
    let mut tags = Vec::new();
    loop {
        let (length, rest) = answer.split_at_checked(4).ok_or_else(odd)?;
        let length = std::str::from_utf8(length).map_err(|_| odd())?;
        let length = usize::from_str_radix(length, 16).map_err(|_| odd())?;
        if length == 0 {
            break;
        }
        let line = length.checked_sub(4).and_then(|n| rest.split_at_checked(n));
        let (line, rest) = line.ok_or_else(odd)?;
        answer = rest;
        let line = String::from_utf8_lossy(line);
        let mut words = line.trim_end().split(' ');
        let (Some(id), Some(name)) = (words.next(), words.next()) else {
            continue;
        };
        if name == "HEAD" {
            head = Some(id.to_owned());
        } else if let Some(tag) = name.strip_prefix("refs/tags/") {
            // An annotated tag is an object of its own, which names the commit.
            let commit = words.find_map(|word| word.strip_prefix("peeled:"));
            tags.push((commit.unwrap_or(id).to_owned(), tag.to_owned()));
        }
    }
    let head = head.filter(|head| id_ok(head)).ok_or(Error::Empty)?;
    Ok(Refs { head, tags })
}

/// Whether `id` is a whole commit id.
pub fn id_ok(id: &str) -> bool {
    id.len() == 40 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The history up to `head` in git's own form, as GitHub sends it.
pub async fn history(
    state: &Resources,
    token: &str,
    repo: &str,
    head: &str,
    permit: OwnedSemaphorePermit,
) -> Result<Body, Error> {
    let filter = format!("filter blob:limit={LARGEST_FILE}");
    let want = format!("want {head}");
    let arguments = ["no-progress", "ofs-delta", &filter, &want, "done"];
    let answer = ask(state, token, repo, request("fetch", &arguments)).await?;
    Ok(Body::new(Passing {
        body: answer.into(),
        left: PACK_LIMIT,
        _permit: permit,
    }))
}

/// GitHub's answer on its way to the browser, cut off past the limit.
struct Passing {
    body: reqwest::Body,
    left: usize,
    _permit: OwnedSemaphorePermit,
}

impl HttpBody for Passing {
    type Data = Bytes;
    type Error = axum::BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        let frame = ready!(Pin::new(&mut self.body).poll_frame(cx));
        let sent = frame.as_ref().and_then(|frame| frame.as_ref().ok());
        let length = sent.and_then(Frame::data_ref).map_or(0, Bytes::len);
        Poll::Ready(match self.left.checked_sub(length) {
            Some(left) => {
                self.left = left;
                frame.map(|frame| frame.map_err(Into::into))
            }
            None => Some(Err("the pack is over the limit".into())),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_lines_after_their_lengths() {
        let made = request("fetch", &["ofs-delta", "done"]);
        let expected = "0012command=fetch\n0001000eofs-delta\n0009done\n0000";
        assert_eq!(String::from_utf8(made).unwrap(), expected);
    }

    #[test]
    fn refs_are_read_with_the_commit_of_an_annotated_tag() {
        let (a, b) = ("a".repeat(40), "b".repeat(40));
        let line = |text: String| format!("{:04x}{text}\n", text.len() + 5);
        let answer = [
            line(format!("{a} HEAD symref-target:refs/heads/main")),
            line(format!("{b} refs/tags/v1.0")),
            line(format!("{b} refs/tags/v2.0 peeled:{a}")),
            "0000".to_owned(),
        ]
        .concat();
        let refs = refs_in(answer.as_bytes()).unwrap();
        assert_eq!(refs.head, a);
        let expected = [(b, "v1.0".to_owned()), (a, "v2.0".to_owned())];
        assert_eq!(refs.tags, expected);

        // A repository without a commit has no HEAD.
        assert!(matches!(refs_in(b"0000"), Err(Error::Empty)));
        for cut in ["", "00", "0032abc", "0003", "zzzz"] {
            let read = refs_in(cut.as_bytes());
            assert!(matches!(read, Err(Error::Failed(_))), "{cut}");
        }
    }
}
