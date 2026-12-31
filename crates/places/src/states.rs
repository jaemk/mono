//! The states and territories that places are in, by code, in order of code.

/// The 50 states, DC, and the five territories. A place's state is its position here.
pub const STATES: [(&str, &str); 56] = [
    ("AK", "Alaska"),
    ("AL", "Alabama"),
    ("AR", "Arkansas"),
    ("AS", "American Samoa"),
    ("AZ", "Arizona"),
    ("CA", "California"),
    ("CO", "Colorado"),
    ("CT", "Connecticut"),
    ("DC", "District of Columbia"),
    ("DE", "Delaware"),
    ("FL", "Florida"),
    ("GA", "Georgia"),
    ("GU", "Guam"),
    ("HI", "Hawaii"),
    ("IA", "Iowa"),
    ("ID", "Idaho"),
    ("IL", "Illinois"),
    ("IN", "Indiana"),
    ("KS", "Kansas"),
    ("KY", "Kentucky"),
    ("LA", "Louisiana"),
    ("MA", "Massachusetts"),
    ("MD", "Maryland"),
    ("ME", "Maine"),
    ("MI", "Michigan"),
    ("MN", "Minnesota"),
    ("MO", "Missouri"),
    ("MP", "Northern Mariana Islands"),
    ("MS", "Mississippi"),
    ("MT", "Montana"),
    ("NC", "North Carolina"),
    ("ND", "North Dakota"),
    ("NE", "Nebraska"),
    ("NH", "New Hampshire"),
    ("NJ", "New Jersey"),
    ("NM", "New Mexico"),
    ("NV", "Nevada"),
    ("NY", "New York"),
    ("OH", "Ohio"),
    ("OK", "Oklahoma"),
    ("OR", "Oregon"),
    ("PA", "Pennsylvania"),
    ("PR", "Puerto Rico"),
    ("RI", "Rhode Island"),
    ("SC", "South Carolina"),
    ("SD", "South Dakota"),
    ("TN", "Tennessee"),
    ("TX", "Texas"),
    ("UT", "Utah"),
    ("VA", "Virginia"),
    ("VI", "U.S. Virgin Islands"),
    ("VT", "Vermont"),
    ("WA", "Washington"),
    ("WI", "Wisconsin"),
    ("WV", "West Virginia"),
    ("WY", "Wyoming"),
];

/// Other names that a state or territory goes by: the older abbreviations of the post office and
/// the style books (`Fla.`, `W. Va.`), and other names of the territories. Compared as the data is
/// normalized, so `N. Mex.` is `north mex`, and a state part of single letters is joined first
/// (`N. J.` is `nj`, which is the code).
pub const OTHER_NAMES: &[(&str, &str)] = &[
    ("AL", "Ala."),
    ("AK", "Alas."),
    ("AS", "Amer. Samoa"),
    ("AZ", "Ariz."),
    ("AR", "Ark."),
    ("CA", "Calif."),
    ("CA", "Cal."),
    ("CO", "Colo."),
    ("CO", "Col."),
    ("CT", "Conn."),
    ("DE", "Del."),
    ("FL", "Fla."),
    ("IL", "Ill."),
    ("IN", "Ind."),
    ("KS", "Kans."),
    ("KS", "Kan."),
    ("MA", "Mass."),
    ("MI", "Mich."),
    ("MN", "Minn."),
    ("MS", "Miss."),
    ("MP", "Northern Marianas"),
    ("MP", "N. Mariana Islands"),
    ("MT", "Mont."),
    ("NC", "N. Car."),
    ("ND", "N. Dak."),
    ("NE", "Neb."),
    ("NE", "Nebr."),
    ("NM", "N. Mex."),
    ("NV", "Nev."),
    ("OK", "Okla."),
    ("OK", "Okl."),
    ("OR", "Ore."),
    ("OR", "Oreg."),
    ("PA", "Penn."),
    ("PA", "Penna."),
    ("SC", "S. Car."),
    ("SD", "S. Dak."),
    ("TN", "Tenn."),
    ("TX", "Tex."),
    ("VI", "Virgin Islands"),
    ("VI", "United States Virgin Islands"),
    ("VI", "US Virgin Islands"),
    ("VI", "USVI"),
    ("WA", "Wash."),
    ("WI", "Wis."),
    ("WI", "Wisc."),
    ("WV", "W. Va."),
    ("WY", "Wyo."),
];

/// What can follow a place to say it is in the United States.
pub const COUNTRIES: [&str; 5] = [
    "usa",
    "us",
    "united states",
    "united states of america",
    "america",
];

/// The position of a state or territory by its code, as written in the data.
pub fn position(code: &str) -> Option<usize> {
    STATES.iter().position(|(c, _)| *c == code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_states_are_in_order_of_code_and_the_data_uses_that_order() {
        assert!(STATES.windows(2).all(|w| w[0].0 < w[1].0));
        assert!(STATES.len() < 255, "a state is a byte in the groups");
        assert_eq!(position("RI"), Some(43));
        assert_eq!(position("ri"), None);
        for (code, _) in OTHER_NAMES {
            assert!(position(code).is_some());
        }
    }
}
