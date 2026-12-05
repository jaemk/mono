//! Decode adapters for nullable jiff columns.
//!
//! `jiff-sqlx` implements the sqlx traits on its own wrapper types. A non-null
//! column decodes straight into a jiff field with
//! `#[sqlx(try_from = "jiff_sqlx::Timestamp")]`; a nullable one uses
//! `#[sqlx(try_from = "common::sql_time::NullableTimestamp")]` (or
//! `NullableDate`) so the field can stay `Option<jiff::Timestamp>`.

use sqlx::decode::Decode;
use sqlx::error::BoxDynError;
use sqlx::postgres::{PgTypeInfo, PgValueRef, Postgres};
use sqlx::types::Type;

macro_rules! nullable {
    ($name:ident, $wrapper:ty, $jiff:ty) => {
        #[doc = concat!("A nullable `", stringify!($jiff), "` column.")]
        pub struct $name(Option<$wrapper>);

        impl Type<Postgres> for $name {
            fn type_info() -> PgTypeInfo {
                <$wrapper as Type<Postgres>>::type_info()
            }

            fn compatible(ty: &PgTypeInfo) -> bool {
                <$wrapper as Type<Postgres>>::compatible(ty)
            }
        }

        impl<'r> Decode<'r, Postgres> for $name {
            fn decode(value: PgValueRef<'r>) -> Result<Self, BoxDynError> {
                Ok(Self(<Option<$wrapper> as Decode<'r, Postgres>>::decode(
                    value,
                )?))
            }
        }

        impl From<$name> for Option<$jiff> {
            fn from(v: $name) -> Self {
                v.0.map(|w| w.to_jiff())
            }
        }
    };
}

nullable!(NullableTimestamp, jiff_sqlx::Timestamp, jiff::Timestamp);
nullable!(NullableDate, jiff_sqlx::Date, jiff::civil::Date);
