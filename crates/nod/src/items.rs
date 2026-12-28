//! The things in a request for more than one (NOD-84). They are decided on and
//! bought together, at the request's price; what each costs is for reading.

use crate::error::{ApiError, Result};
use crate::money::check_price;
use crate::requests::{check_link, text, MAX_TITLE_CHARS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The most things in a request. One is a request without a list.
pub const MAX_ITEMS: usize = 20;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    pub title: String,
    #[serde(default)]
    pub price_cents: Option<i64>,
    #[serde(default)]
    pub link: Option<String>,
}

/// The items as sent, checked: none, or at least two.
pub fn clean(raw: &[Item]) -> Result<Vec<Item>> {
    if raw.len() == 1 || raw.len() > MAX_ITEMS {
        return Err(ApiError::invalid(format!(
            "a request lists 2 to {MAX_ITEMS} items, or none when it's for one thing"
        )));
    }
    raw.iter()
        .map(|i| {
            Ok(Item {
                title: text(&i.title, "each item", 1, MAX_TITLE_CHARS, false)?,
                price_cents: i
                    .price_cents
                    .map(|c| check_price(c, "each item's price"))
                    .transpose()?,
                link: check_link(i.link.as_deref())?,
            })
        })
        .collect()
}

/// The items as the database has them, null for none.
pub fn stored(items: &[Item]) -> Option<Value> {
    (!items.is_empty()).then(|| json!(items))
}

/// The items of a row's json.
pub fn from_stored(v: Option<Value>) -> Result<Vec<Item>> {
    match v {
        Some(v) => serde_json::from_value(v).map_err(|_| ApiError::internal("stored items")),
        None => Ok(vec![]),
    }
}

/// What an edit's history says the items were: without their links, which
/// would make each edit as long as all of them.
pub fn were(items: &[Item]) -> Value {
    items
        .iter()
        .map(|i| json!({ "title": i.title, "price_cents": i.price_cents }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(title: &str, price_cents: Option<i64>, link: Option<&str>) -> Item {
        Item {
            title: title.to_string(),
            price_cents,
            link: link.map(String::from),
        }
    }

    #[test]
    fn items_are_none_or_a_few_and_each_is_checked() {
        let tent = item(" tent ", Some(20_000), Some(" https://rei.com/tent "));
        let stove = item("stove", None, Some(""));
        assert_eq!(
            clean(&[tent.clone(), stove.clone()]).unwrap(),
            [
                item("tent", Some(20_000), Some("https://rei.com/tent")),
                item("stove", None, None)
            ]
        );
        assert_eq!(clean(&[]).unwrap(), []);
        assert!(clean(&vec![tent.clone(); MAX_ITEMS]).is_ok());
        for bad in [
            vec![tent.clone()],
            vec![tent.clone(); MAX_ITEMS + 1],
            vec![tent.clone(), item(" ", None, None)],
            vec![tent.clone(), item("stove", Some(0), None)],
            vec![tent, item("stove", None, Some("javascript:alert(1)"))],
        ] {
            assert_eq!(clean(&bad).unwrap_err().code, "invalid", "{bad:?}");
        }
    }

    #[test]
    fn items_are_stored_as_they_were() {
        let items = vec![
            item("a", Some(1), None),
            item("b", None, Some("http://x.co")),
        ];
        assert_eq!(from_stored(stored(&items)).unwrap(), items);
        assert_eq!(stored(&[]), None);
        assert_eq!(from_stored(None).unwrap(), []);
        assert!(from_stored(Some(json!("a"))).is_err());
        assert_eq!(
            were(&items),
            json!([{ "title": "a", "price_cents": 1 }, { "title": "b", "price_cents": null }])
        );
    }
}
