//! The watches, warnings, and advisories in effect for the forecast's spot.

use super::{fetch, kept::Kept, local, spot::Spot};
use futures_util::FutureExt;
use jiff::{tz::TimeZone, SignedDuration, Timestamp};
use serde::{Deserialize, Serialize};
use std::{sync::LazyLock, time::Duration};

#[derive(Deserialize)]
struct Response {
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    properties: Properties,
}

/// An alert as weather.gov gives it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Properties {
    event: String,
    status: String,
    message_type: String,
    severity: String,
    urgency: String,
    onset: Option<Timestamp>,
    /// When the message runs out, which can be before the weather does.
    expires: Option<Timestamp>,
    ends: Option<Timestamp>,
    sent: Option<Timestamp>,
    sender_name: Option<String>,
    description: Option<String>,
    instruction: Option<String>,
}

/// How much an alert stands out, most first.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Dangerous, and happening or about to.
    High,
    /// Dangerous but only possible, or a nuisance.
    Mid,
    Low,
}

impl Level {
    fn of(severity: &str, urgency: &str) -> Self {
        match (severity, urgency) {
            ("Extreme" | "Severe", "Immediate" | "Expected") => Level::High,
            ("Extreme" | "Severe" | "Moderate", _) => Level::Mid,
            _ => Level::Low,
        }
    }
}

/// A paragraph of an alert. Most open with what they are about, "* WHAT...".
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Paragraph {
    pub label: Option<String>,
    pub lines: Vec<String>,
}

impl Paragraph {
    /// Alerts are wrapped at 69 characters: only a dash starts a new line.
    fn parse(text: &str) -> Self {
        let text = text.strip_prefix("* ").unwrap_or(text);
        let (label, text) = match text.split_once("...") {
            Some((label, rest)) if is_label(label) => (Some(sentence_case(label)), rest),
            _ => (None, text),
        };
        let mut lines: Vec<String> = Vec::new();
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            match (line.strip_prefix("- "), lines.last_mut()) {
                (Some(item), _) => lines.push(item.to_string()),
                (None, Some(last)) => {
                    last.push(' ');
                    last.push_str(line);
                }
                (None, None) => lines.push(line.to_string()),
            }
        }
        Paragraph { label, lines }
    }

    /// Whether this one says what is happening.
    fn is_gist(&self) -> bool {
        matches!(self.label.as_deref(), Some("What" | "Hazard"))
    }
}

fn is_label(text: &str) -> bool {
    let known = |c: char| c.is_ascii_uppercase() || matches!(c, ' ' | '/' | '-');
    !text.is_empty() && text.len() <= 40 && text.chars().all(known)
}

fn sentence_case(label: &str) -> String {
    let (first, rest) = label.split_at(1);
    format!("{first}{}", rest.to_ascii_lowercase())
}

fn paragraphs(text: &str) -> Vec<Paragraph> {
    // warnings open with the id of the product, like FFWBOX
    let is_id = |p: &str| p.len() == 6 && p.chars().all(|c| c.is_ascii_uppercase());
    text.split("\n\n")
        .map(str::trim)
        .filter(|p| !p.is_empty() && !is_id(p))
        .map(Paragraph::parse)
        .filter(|p| !p.lines.is_empty())
        .collect()
}

/// A watch, warning, or advisory.
#[derive(Clone, Debug)]
pub struct Alert {
    pub event: String,
    pub level: Level,
    pub from: Option<Timestamp>,
    pub until: Option<Timestamp>,
    pub issued: Option<Timestamp>,
    pub issuer: Option<String>,
    /// What is happening, when the alert has a paragraph for that.
    pub gist: Option<String>,
    pub details: Vec<Paragraph>,
}

impl Alert {
    fn new(p: Properties) -> Self {
        let mut details = paragraphs(p.description.as_deref().unwrap_or_default());
        let gist = details
            .iter()
            .position(Paragraph::is_gist)
            .map(|i| details.remove(i).lines.join(" "));
        details.extend(paragraphs(p.instruction.as_deref().unwrap_or_default()));
        Alert {
            level: Level::of(&p.severity, &p.urgency),
            event: p.event,
            from: p.onset,
            until: p.ends.or(p.expires),
            issued: p.sent,
            issuer: p.sender_name,
            gist,
            details,
        }
    }

    /// "until Fri 5 AM", or "from Sat 1 AM until Sat 7 PM" for one to come.
    fn when(&self, now: Timestamp, zone: &TimeZone) -> String {
        let from = self.from.filter(|t| *t > now);
        let clock = |t| clock(t, now, zone);
        match (from.map(clock), self.until.map(clock)) {
            (Some(from), Some(until)) => format!("from {from} until {until}"),
            (Some(from), None) => format!("from {from}"),
            (None, Some(until)) => format!("until {until}"),
            (None, None) => "in effect".to_string(),
        }
    }
}

/// A time near `now`, with the date once the day of the week could be another
/// week's.
fn clock(t: Timestamp, now: Timestamp, zone: &TimeZone) -> String {
    let near = t.duration_since(now).abs() < SignedDuration::from_hours(6 * 24);
    let day = local(t, zone, if near { "%a" } else { "%b %-d" });
    let time = local(t, zone, "%-I:%M %p").replace(":00 ", " ");
    format!("{day} {time}")
}

/// The alerts in effect when they were `checked`.
#[derive(Clone, Debug)]
pub struct Alerts {
    pub checked: Timestamp,
    pub alerts: Vec<Alert>,
}

/// How long a check is new.
const NEW_FOR: Duration = Duration::from_secs(5 * 60);

pub static ALERTS: LazyLock<Kept<Alerts, String>> =
    LazyLock::new(|| Kept::new(NEW_FOR, STALE.unsigned_abs(), |url| get(url).boxed()));

/// Where the alerts for `spot` are.
pub fn address(api: &str, spot: &Spot) -> String {
    format!("{api}/alerts/active?point={}", spot.at())
}

async fn get(url: String) -> Result<Alerts, String> {
    let found: Response = fetch(&url).await.map_err(|e| {
        let e = anyhow::Error::from(e);
        tracing::error!("failed to get weather alerts: {e:#}");
        e.to_string()
    })?;
    Ok(Alerts {
        checked: Timestamp::now(),
        alerts: alerts(found),
    })
}

fn alerts(found: Response) -> Vec<Alert> {
    let mut alerts: Vec<Alert> = found
        .features
        .into_iter()
        .map(|f| f.properties)
        // the others are tests and drills, or take an alert back
        .filter(|p| p.status == "Actual" && p.message_type != "Cancel")
        .map(Alert::new)
        .collect();
    alerts.sort_by_key(|a| (a.level, a.from));
    alerts
}

/// An alert as the page shows it.
#[derive(Serialize, Debug)]
pub struct AlertView {
    pub event: String,
    pub level: Level,
    pub when: String,
    pub gist: Option<String>,
    pub details: Vec<Paragraph>,
    pub issued: String,
}

#[derive(Serialize, Debug)]
pub struct AlertsView {
    pub alerts: Vec<AlertView>,
    /// Said when there may be alerts nobody knows of: a page that shows none
    /// reads as there being none.
    pub unchecked: Option<String>,
}

/// How old a check can be before the page says so, and before a visitor waits
/// for the next one however long it takes.
const STALE: SignedDuration = SignedDuration::from_mins(15);

/// The alerts that aren't over, from the ones found last.
pub fn view(found: Option<&Alerts>, now: Timestamp, zone: &TimeZone) -> AlertsView {
    let Some(found) = found else {
        return AlertsView {
            alerts: vec![],
            unchecked: Some("Couldn't check for weather alerts.".to_string()),
        };
    };
    let alerts = found
        .alerts
        .iter()
        .filter(|a| a.until.is_none_or(|t| t > now))
        .map(|a| AlertView {
            event: a.event.clone(),
            level: a.level,
            when: a.when(now, zone),
            gist: a.gist.clone(),
            details: a.details.clone(),
            issued: a
                .issuer
                .iter()
                .cloned()
                .chain(a.issued.map(|t| clock(t, now, zone)))
                .collect::<Vec<_>>()
                .join(", "),
        })
        .collect();
    let stale = now.duration_since(found.checked) > STALE;
    AlertsView {
        alerts,
        unchecked: stale.then(|| {
            let checked = clock(found.checked, now, zone);
            format!("Couldn't check for new weather alerts since {checked}.")
        }),
    }
}

/// The alerts as plain text, one paragraph each.
pub fn plain_text(view: &AlertsView) -> String {
    view.alerts
        .iter()
        .map(|a| match &a.gist {
            Some(gist) => format!("{} {}\n{gist}", a.event, a.when),
            None => format!("{} {}", a.event, a.when),
        })
        .chain(view.unchecked.clone())
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two alerts for Charlestown on December 25, 2026, with their areas cut
    /// short, along with a drill and one that was taken back.
    fn found() -> Response {
        let alert = |event: &str, status: &str, message_type: &str, urgency: &str| {
            serde_json::json!({
                "event": event, "status": status, "messageType": message_type,
                "severity": "Severe", "urgency": urgency,
                "onset": "2026-12-24T21:06:00-05:00",
                "expires": "2026-12-25T04:00:00-05:00",
                "ends": "2026-12-25T05:00:00-05:00",
                "sent": "2026-12-24T21:06:00-05:00",
                "senderName": "NWS Boston/Norton MA",
                "description": null, "instruction": null,
            })
        };
        let mut watch = alert("Flood Watch", "Actual", "Update", "Future");
        watch["ends"] = serde_json::Value::Null;
        watch["expires"] = "2026-12-25T10:00:00-05:00".into();
        watch["description"] = "* WHAT...Flooding caused by excessive rainfall continues to be\npossible.\n\n* WHERE...Rhode Island, including the following\nareas, Newport RI and Washington RI.\n\n* ADDITIONAL DETAILS...\n- Rain continues to fall in Southern New England. A widespread 3-5\"\nof rain has fallen.\n- http://www.weather.gov/safety/flood".into();
        watch["instruction"] =
            "You should monitor later forecasts and be alert for possible Flood\nWarnings.".into();
        let mut warning = alert("Flash Flood Warning", "Actual", "Alert", "Immediate");
        warning["description"] = "FFWBOX\n\nThe National Weather Service in Norton has issued a\n\n* Flash Flood Warning for...\nNewport County in Rhode Island...\nWashington County in Rhode Island...\n\n* Until 500 AM EST Friday.\n\nHAZARD...Life threatening flash flooding. Heavy rain producing\nflash flooding.\n\nSOURCE...Radar indicated.".into();
        let all = [
            watch,
            alert("Tornado Warning", "Exercise", "Alert", "Immediate"),
            alert("Wind Advisory", "Actual", "Cancel", "Past"),
            warning,
        ];
        let features: Vec<_> = all
            .into_iter()
            .map(|p| serde_json::json!({ "properties": p }))
            .collect();
        serde_json::from_value(serde_json::json!({ "features": features })).unwrap()
    }

    fn at(time: &str) -> Timestamp {
        time.parse().unwrap()
    }

    fn eastern() -> TimeZone {
        TimeZone::get("America/New_York").unwrap()
    }

    fn view(found: Option<&Alerts>, now: Timestamp) -> AlertsView {
        super::view(found, now, &eastern())
    }

    fn checked(time: &str) -> Alerts {
        Alerts {
            checked: at(time),
            alerts: alerts(found()),
        }
    }

    #[test]
    fn test_what_is_happening_now_comes_first() {
        let alerts = alerts(found());
        let order: Vec<_> = alerts.iter().map(|a| (a.event.as_str(), a.level)).collect();
        assert_eq!(
            order,
            [
                ("Flash Flood Warning", Level::High),
                ("Flood Watch", Level::Mid)
            ]
        );
    }

    #[test]
    fn test_levels() {
        assert_eq!(Level::of("Extreme", "Expected"), Level::High);
        assert_eq!(Level::of("Extreme", "Future"), Level::Mid);
        assert_eq!(Level::of("Moderate", "Immediate"), Level::Mid);
        assert_eq!(Level::of("Minor", "Expected"), Level::Low);
        assert_eq!(Level::of("Unknown", "Unknown"), Level::Low);
    }

    #[test]
    fn test_the_text_is_unwrapped_and_labeled() {
        let alerts = alerts(found());
        assert_eq!(
            alerts[0].gist.as_deref(),
            Some("Life threatening flash flooding. Heavy rain producing flash flooding.")
        );
        let read = |a: &Alert| -> Vec<(Option<String>, Vec<String>)> {
            let details = a.details.iter();
            details
                .map(|p| (p.label.clone(), p.lines.clone()))
                .collect()
        };
        let p = |label: Option<&str>, lines: &[&str]| {
            let lines = lines.iter().map(|l| l.to_string()).collect::<Vec<_>>();
            (label.map(str::to_string), lines)
        };
        assert_eq!(
            read(&alerts[0]),
            [
                p(None, &["The National Weather Service in Norton has issued a"]),
                p(None, &["Flash Flood Warning for... Newport County in Rhode Island... Washington County in Rhode Island..."]),
                p(None, &["Until 500 AM EST Friday."]),
                p(Some("Source"), &["Radar indicated."]),
            ]
        );
        assert_eq!(
            alerts[1].gist.as_deref(),
            Some("Flooding caused by excessive rainfall continues to be possible.")
        );
        assert_eq!(
            read(&alerts[1]),
            [
                p(Some("Where"), &["Rhode Island, including the following areas, Newport RI and Washington RI."]),
                p(Some("Additional details"), &[
                    "Rain continues to fall in Southern New England. A widespread 3-5\" of rain has fallen.",
                    "http://www.weather.gov/safety/flood",
                ]),
                p(None, &["You should monitor later forecasts and be alert for possible Flood Warnings."]),
            ]
        );
    }

    #[test]
    fn test_an_alert_is_shown_until_it_ends() {
        let found = checked("2026-12-25T04:00:00Z");
        let shown = |time: &str| -> Vec<(String, String)> {
            let view = view(Some(&found), at(time));
            view.alerts.into_iter().map(|a| (a.event, a.when)).collect()
        };
        let warning = ("Flash Flood Warning".into(), "until Fri 5 AM".into());
        let watch = ("Flood Watch".into(), "until Fri 10 AM".into());
        assert_eq!(shown("2026-12-25T09:59:59Z"), [warning, watch.clone()]);
        assert_eq!(shown("2026-12-25T10:00:00Z"), [watch]);
        assert!(shown("2026-12-25T15:00:00Z").is_empty());
    }

    #[test]
    fn test_when_an_alert_is_for() {
        let mut alert = alerts(found()).remove(0);
        let now = at("2026-12-24T18:00:00-05:00");
        let zone = eastern();
        assert_eq!(alert.when(now, &zone), "from Thu 9:06 PM until Fri 5 AM");
        let honolulu = TimeZone::get("Pacific/Honolulu").unwrap();
        assert_eq!(
            alert.when(now, &honolulu),
            "from Thu 4:06 PM until Fri 12 AM"
        );
        alert.until = None;
        assert_eq!(alert.when(now, &zone), "from Thu 9:06 PM");
        alert.from = None;
        assert_eq!(alert.when(now, &zone), "in effect");
        alert.until = Some(at("2027-01-02T12:00:00-05:00"));
        assert_eq!(alert.when(now, &zone), "until Jan 2 12 PM");
    }

    #[test]
    fn test_a_failed_check_is_said() {
        let never = view(None, at("2026-12-25T06:00:00Z"));
        assert!(never.alerts.is_empty());
        assert_eq!(
            never.unchecked.as_deref(),
            Some("Couldn't check for weather alerts.")
        );
        let found = checked("2026-12-25T06:00:00Z");
        let fresh = view(Some(&found), at("2026-12-25T06:15:00Z"));
        assert_eq!(fresh.unchecked, None);
        let stale = view(Some(&found), at("2026-12-25T06:16:00Z"));
        assert_eq!(stale.alerts.len(), 2);
        assert_eq!(
            stale.unchecked.as_deref(),
            Some("Couldn't check for new weather alerts since Fri 1 AM.")
        );
    }

    #[test]
    fn test_plain_text_has_a_paragraph_per_alert() {
        let found = checked("2026-12-25T06:00:00Z");
        let text = plain_text(&view(Some(&found), at("2026-12-25T06:00:00Z")));
        assert_eq!(
            text,
            "Flash Flood Warning until Fri 5 AM\n\
             Life threatening flash flooding. Heavy rain producing flash flooding.\n\n\
             Flood Watch until Fri 10 AM\n\
             Flooding caused by excessive rainfall continues to be possible."
        );
    }
}
