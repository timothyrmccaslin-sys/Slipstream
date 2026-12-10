//! Countries for driver flags: ISO 3166-1 codes, display names, and parsing of what viewers type after `!join`.
//!
//! Precedence for a driver's flag (see [`crate::game::Game::join`]): a country typed with `!join <country>` wins for
//! that race; otherwise the saved profile country; otherwise a random country for that join.

/// (alpha-2, alpha-3, display name), sorted by alpha-2.
pub const COUNTRIES: [(&str, &str, &str); 249] = [
    ("AD", "AND", "Andorra"),
    ("AE", "ARE", "United Arab Emirates"),
    ("AF", "AFG", "Afghanistan"),
    ("AG", "ATG", "Antigua and Barbuda"),
    ("AI", "AIA", "Anguilla"),
    ("AL", "ALB", "Albania"),
    ("AM", "ARM", "Armenia"),
    ("AO", "AGO", "Angola"),
    ("AQ", "ATA", "Antarctica"),
    ("AR", "ARG", "Argentina"),
    ("AS", "ASM", "American Samoa"),
    ("AT", "AUT", "Austria"),
    ("AU", "AUS", "Australia"),
    ("AW", "ABW", "Aruba"),
    ("AX", "ALA", "Åland Islands"),
    ("AZ", "AZE", "Azerbaijan"),
    ("BA", "BIH", "Bosnia and Herzegovina"),
    ("BB", "BRB", "Barbados"),
    ("BD", "BGD", "Bangladesh"),
    ("BE", "BEL", "Belgium"),
    ("BF", "BFA", "Burkina Faso"),
    ("BG", "BGR", "Bulgaria"),
    ("BH", "BHR", "Bahrain"),
    ("BI", "BDI", "Burundi"),
    ("BJ", "BEN", "Benin"),
    ("BL", "BLM", "Saint Barthélemy"),
    ("BM", "BMU", "Bermuda"),
    ("BN", "BRN", "Brunei"),
    ("BO", "BOL", "Bolivia"),
    ("BQ", "BES", "Caribbean Netherlands"),
    ("BR", "BRA", "Brazil"),
    ("BS", "BHS", "Bahamas"),
    ("BT", "BTN", "Bhutan"),
    ("BV", "BVT", "Bouvet Island"),
    ("BW", "BWA", "Botswana"),
    ("BY", "BLR", "Belarus"),
    ("BZ", "BLZ", "Belize"),
    ("CA", "CAN", "Canada"),
    ("CC", "CCK", "Cocos (Keeling) Islands"),
    ("CD", "COD", "DR Congo"),
    ("CF", "CAF", "Central African Republic"),
    ("CG", "COG", "Congo"),
    ("CH", "CHE", "Switzerland"),
    ("CI", "CIV", "Côte d'Ivoire"),
    ("CK", "COK", "Cook Islands"),
    ("CL", "CHL", "Chile"),
    ("CM", "CMR", "Cameroon"),
    ("CN", "CHN", "China"),
    ("CO", "COL", "Colombia"),
    ("CR", "CRI", "Costa Rica"),
    ("CU", "CUB", "Cuba"),
    ("CV", "CPV", "Cabo Verde"),
    ("CW", "CUW", "Curaçao"),
    ("CX", "CXR", "Christmas Island"),
    ("CY", "CYP", "Cyprus"),
    ("CZ", "CZE", "Czechia"),
    ("DE", "DEU", "Germany"),
    ("DJ", "DJI", "Djibouti"),
    ("DK", "DNK", "Denmark"),
    ("DM", "DMA", "Dominica"),
    ("DO", "DOM", "Dominican Republic"),
    ("DZ", "DZA", "Algeria"),
    ("EC", "ECU", "Ecuador"),
    ("EE", "EST", "Estonia"),
    ("EG", "EGY", "Egypt"),
    ("EH", "ESH", "Western Sahara"),
    ("ER", "ERI", "Eritrea"),
    ("ES", "ESP", "Spain"),
    ("ET", "ETH", "Ethiopia"),
    ("FI", "FIN", "Finland"),
    ("FJ", "FJI", "Fiji"),
    ("FK", "FLK", "Falkland Islands (Malvinas)"),
    ("FM", "FSM", "Micronesia"),
    ("FO", "FRO", "Faroe Islands"),
    ("FR", "FRA", "France"),
    ("GA", "GAB", "Gabon"),
    ("GB", "GBR", "United Kingdom"),
    ("GD", "GRD", "Grenada"),
    ("GE", "GEO", "Georgia"),
    ("GF", "GUF", "French Guiana"),
    ("GG", "GGY", "Guernsey"),
    ("GH", "GHA", "Ghana"),
    ("GI", "GIB", "Gibraltar"),
    ("GL", "GRL", "Greenland"),
    ("GM", "GMB", "Gambia"),
    ("GN", "GIN", "Guinea"),
    ("GP", "GLP", "Guadeloupe"),
    ("GQ", "GNQ", "Equatorial Guinea"),
    ("GR", "GRC", "Greece"),
    ("GS", "SGS", "South Georgia and the South Sandwich Islands"),
    ("GT", "GTM", "Guatemala"),
    ("GU", "GUM", "Guam"),
    ("GW", "GNB", "Guinea-Bissau"),
    ("GY", "GUY", "Guyana"),
    ("HK", "HKG", "Hong Kong"),
    ("HM", "HMD", "Heard Island and McDonald Islands"),
    ("HN", "HND", "Honduras"),
    ("HR", "HRV", "Croatia"),
    ("HT", "HTI", "Haiti"),
    ("HU", "HUN", "Hungary"),
    ("ID", "IDN", "Indonesia"),
    ("IE", "IRL", "Ireland"),
    ("IL", "ISR", "Israel"),
    ("IM", "IMN", "Isle of Man"),
    ("IN", "IND", "India"),
    ("IO", "IOT", "British Indian Ocean Territory"),
    ("IQ", "IRQ", "Iraq"),
    ("IR", "IRN", "Iran"),
    ("IS", "ISL", "Iceland"),
    ("IT", "ITA", "Italy"),
    ("JE", "JEY", "Jersey"),
    ("JM", "JAM", "Jamaica"),
    ("JO", "JOR", "Jordan"),
    ("JP", "JPN", "Japan"),
    ("KE", "KEN", "Kenya"),
    ("KG", "KGZ", "Kyrgyzstan"),
    ("KH", "KHM", "Cambodia"),
    ("KI", "KIR", "Kiribati"),
    ("KM", "COM", "Comoros"),
    ("KN", "KNA", "Saint Kitts and Nevis"),
    ("KP", "PRK", "North Korea"),
    ("KR", "KOR", "South Korea"),
    ("KW", "KWT", "Kuwait"),
    ("KY", "CYM", "Cayman Islands"),
    ("KZ", "KAZ", "Kazakhstan"),
    ("LA", "LAO", "Laos"),
    ("LB", "LBN", "Lebanon"),
    ("LC", "LCA", "Saint Lucia"),
    ("LI", "LIE", "Liechtenstein"),
    ("LK", "LKA", "Sri Lanka"),
    ("LR", "LBR", "Liberia"),
    ("LS", "LSO", "Lesotho"),
    ("LT", "LTU", "Lithuania"),
    ("LU", "LUX", "Luxembourg"),
    ("LV", "LVA", "Latvia"),
    ("LY", "LBY", "Libya"),
    ("MA", "MAR", "Morocco"),
    ("MC", "MCO", "Monaco"),
    ("MD", "MDA", "Moldova"),
    ("ME", "MNE", "Montenegro"),
    ("MF", "MAF", "Saint Martin"),
    ("MG", "MDG", "Madagascar"),
    ("MH", "MHL", "Marshall Islands"),
    ("MK", "MKD", "North Macedonia"),
    ("ML", "MLI", "Mali"),
    ("MM", "MMR", "Myanmar"),
    ("MN", "MNG", "Mongolia"),
    ("MO", "MAC", "Macao"),
    ("MP", "MNP", "Northern Mariana Islands"),
    ("MQ", "MTQ", "Martinique"),
    ("MR", "MRT", "Mauritania"),
    ("MS", "MSR", "Montserrat"),
    ("MT", "MLT", "Malta"),
    ("MU", "MUS", "Mauritius"),
    ("MV", "MDV", "Maldives"),
    ("MW", "MWI", "Malawi"),
    ("MX", "MEX", "Mexico"),
    ("MY", "MYS", "Malaysia"),
    ("MZ", "MOZ", "Mozambique"),
    ("NA", "NAM", "Namibia"),
    ("NC", "NCL", "New Caledonia"),
    ("NE", "NER", "Niger"),
    ("NF", "NFK", "Norfolk Island"),
    ("NG", "NGA", "Nigeria"),
    ("NI", "NIC", "Nicaragua"),
    ("NL", "NLD", "Netherlands"),
    ("NO", "NOR", "Norway"),
    ("NP", "NPL", "Nepal"),
    ("NR", "NRU", "Nauru"),
    ("NU", "NIU", "Niue"),
    ("NZ", "NZL", "New Zealand"),
    ("OM", "OMN", "Oman"),
    ("PA", "PAN", "Panama"),
    ("PE", "PER", "Peru"),
    ("PF", "PYF", "French Polynesia"),
    ("PG", "PNG", "Papua New Guinea"),
    ("PH", "PHL", "Philippines"),
    ("PK", "PAK", "Pakistan"),
    ("PL", "POL", "Poland"),
    ("PM", "SPM", "Saint Pierre and Miquelon"),
    ("PN", "PCN", "Pitcairn"),
    ("PR", "PRI", "Puerto Rico"),
    ("PS", "PSE", "Palestine"),
    ("PT", "PRT", "Portugal"),
    ("PW", "PLW", "Palau"),
    ("PY", "PRY", "Paraguay"),
    ("QA", "QAT", "Qatar"),
    ("RE", "REU", "Réunion"),
    ("RO", "ROU", "Romania"),
    ("RS", "SRB", "Serbia"),
    ("RU", "RUS", "Russia"),
    ("RW", "RWA", "Rwanda"),
    ("SA", "SAU", "Saudi Arabia"),
    ("SB", "SLB", "Solomon Islands"),
    ("SC", "SYC", "Seychelles"),
    ("SD", "SDN", "Sudan"),
    ("SE", "SWE", "Sweden"),
    ("SG", "SGP", "Singapore"),
    ("SH", "SHN", "Saint Helena"),
    ("SI", "SVN", "Slovenia"),
    ("SJ", "SJM", "Svalbard and Jan Mayen"),
    ("SK", "SVK", "Slovakia"),
    ("SL", "SLE", "Sierra Leone"),
    ("SM", "SMR", "San Marino"),
    ("SN", "SEN", "Senegal"),
    ("SO", "SOM", "Somalia"),
    ("SR", "SUR", "Suriname"),
    ("SS", "SSD", "South Sudan"),
    ("ST", "STP", "Sao Tome and Principe"),
    ("SV", "SLV", "El Salvador"),
    ("SX", "SXM", "Sint Maarten"),
    ("SY", "SYR", "Syria"),
    ("SZ", "SWZ", "Eswatini"),
    ("TC", "TCA", "Turks and Caicos Islands"),
    ("TD", "TCD", "Chad"),
    ("TF", "ATF", "French Southern Territories"),
    ("TG", "TGO", "Togo"),
    ("TH", "THA", "Thailand"),
    ("TJ", "TJK", "Tajikistan"),
    ("TK", "TKL", "Tokelau"),
    ("TL", "TLS", "Timor-Leste"),
    ("TM", "TKM", "Turkmenistan"),
    ("TN", "TUN", "Tunisia"),
    ("TO", "TON", "Tonga"),
    ("TR", "TUR", "Turkey"),
    ("TT", "TTO", "Trinidad and Tobago"),
    ("TV", "TUV", "Tuvalu"),
    ("TW", "TWN", "Taiwan"),
    ("TZ", "TZA", "Tanzania"),
    ("UA", "UKR", "Ukraine"),
    ("UG", "UGA", "Uganda"),
    ("UM", "UMI", "United States Minor Outlying Islands"),
    ("US", "USA", "United States"),
    ("UY", "URY", "Uruguay"),
    ("UZ", "UZB", "Uzbekistan"),
    ("VA", "VAT", "Vatican City"),
    ("VC", "VCT", "Saint Vincent and the Grenadines"),
    ("VE", "VEN", "Venezuela"),
    ("VG", "VGB", "Virgin Islands, British"),
    ("VI", "VIR", "Virgin Islands, U.S."),
    ("VN", "VNM", "Vietnam"),
    ("VU", "VUT", "Vanuatu"),
    ("WF", "WLF", "Wallis and Futuna"),
    ("WS", "WSM", "Samoa"),
    ("YE", "YEM", "Yemen"),
    ("YT", "MYT", "Mayotte"),
    ("ZA", "ZAF", "South Africa"),
    ("ZM", "ZMB", "Zambia"),
    ("ZW", "ZWE", "Zimbabwe"),
];

/// Uninhabited or special territories never drawn at random (still selectable by name or code).
const NOT_RANDOM: [&str; 9] = ["AQ", "BV", "HM", "UM", "IO", "TF", "GS", "PN", "VA"];

/// Common names and aliases (lower case, letters and spaces only) → alpha-2.
const ALIASES: &[(&str, &str)] = &[
    ("america", "US"), ("usa", "US"), ("us", "US"), ("united states of america", "US"), ("the us", "US"), ("the usa", "US"),
    ("states", "US"), ("u s a", "US"), ("u s", "US"), ("u k", "GB"), ("murica", "US"),
    ("uk", "GB"), ("great britain", "GB"), ("britain", "GB"), ("england", "GB"), ("scotland", "GB"), ("wales", "GB"),
    ("northern ireland", "GB"), ("the uk", "GB"), ("gbr", "GB"),
    ("holland", "NL"), ("the netherlands", "NL"), ("dutch", "NL"),
    ("china", "CN"), ("prc", "CN"), ("peoples republic of china", "CN"),
    ("russia", "RU"), ("south korea", "KR"), ("korea", "KR"), ("north korea", "KP"),
    ("czech republic", "CZ"), ("czechia", "CZ"), ("turkey", "TR"), ("turkiye", "TR"),
    ("ivory coast", "CI"), ("cote divoire", "CI"), ("vatican", "VA"), ("vatican city", "VA"),
    ("uae", "AE"), ("emirates", "AE"), ("dr congo", "CD"), ("drc", "CD"), ("congo kinshasa", "CD"), ("congo brazzaville", "CG"),
    ("cape verde", "CV"), ("swaziland", "SZ"), ("burma", "MM"), ("macedonia", "MK"), ("east timor", "TL"),
    ("bosnia", "BA"), ("trinidad", "TT"), ("st lucia", "LC"), ("st kitts", "KN"), ("st vincent", "VC"),
    ("deutschland", "DE"), ("espana", "ES"), ("brasil", "BR"), ("italia", "IT"), ("nippon", "JP"), ("mexico", "MX"),
    ("persia", "IR"), ("hong kong", "HK"), ("macau", "MO"), ("taiwan", "TW"), ("palestine", "PS"), ("laos", "LA"),
    ("vietnam", "VN"), ("viet nam", "VN"), ("syria", "SY"), ("moldova", "MD"), ("bolivia", "BO"), ("venezuela", "VE"),
    ("tanzania", "TZ"), ("iran", "IR"), ("brunei", "BN"), ("micronesia", "FM"), ("falklands", "FK"), ("aussie", "AU"),
    ("oz", "AU"), ("kiwi", "NZ"), ("nz", "NZ"), ("ksa", "SA"), ("saudi", "SA"),
];

/// Lower-case, strip accents we know and everything that is not a letter or space; collapse spaces.
fn norm(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for ch in s.chars() {
        let c = match ch {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'Á' | 'À' | 'Â' | 'Ä' | 'Ã' | 'Å' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Î' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'Ó' | 'Ô' | 'Ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' | 'Ú' | 'Ü' => 'u',
            'ç' | 'Ç' => 'c',
            'ñ' | 'Ñ' => 'n',
            c if c.is_ascii_alphabetic() => c.to_ascii_lowercase(),
            '-' | '_' | ' ' | '.' => ' ',
            _ => continue,
        };
        if c == ' ' && (o.is_empty() || o.ends_with(' ')) {
            continue;
        }
        o.push(c);
    }
    o.trim_end().to_string()
}

/// Search words for a country picker: name, codes and aliases, normalised (lower case, letters and spaces).
pub fn search_keys(a2: &str) -> String {
    let mut k = vec![norm(name(a2).unwrap_or("")), a2.to_ascii_lowercase(), alpha3(a2).unwrap_or("").to_ascii_lowercase()];
    k.extend(ALIASES.iter().filter(|(_, c)| *c == a2).map(|(a, _)| a.to_string()));
    k.join("|")
}

/// Does the picker query match this country (empty query matches everything)?
pub fn matches(a2: &str, query: &str) -> bool {
    let q = norm(query);
    q.is_empty() || search_keys(a2).contains(&q)
}

/// Is `a2` a known alpha-2 code (upper case)?
pub fn is_code(a2: &str) -> bool {
    COUNTRIES.binary_search_by(|c| c.0.cmp(a2)).is_ok()
}

/// Display name for an alpha-2 code.
pub fn name(a2: &str) -> Option<&'static str> {
    COUNTRIES.binary_search_by(|c| c.0.cmp(a2)).ok().map(|i| COUNTRIES[i].2)
}

/// Alpha-3 code for an alpha-2 code (shown in the timing tower and the picker).
pub fn alpha3(a2: &str) -> Option<&'static str> {
    COUNTRIES.binary_search_by(|c| c.0.cmp(a2)).ok().map(|i| COUNTRIES[i].1)
}

/// Parse what a viewer typed (alpha-2, alpha-3, name or alias; any case, accents optional) → alpha-2.
pub fn parse(text: &str) -> Option<&'static str> {
    let n = norm(text);
    if n.is_empty() || n.len() > 48 {
        return None;
    }
    if let Some(&(_, a2)) = ALIASES.iter().find(|(k, _)| *k == n) {
        return COUNTRIES.iter().find(|c| c.0 == a2).map(|c| c.0);
    }
    let up = n.to_ascii_uppercase();
    if up.len() == 2 {
        return COUNTRIES.iter().find(|c| c.0 == up).map(|c| c.0);
    }
    if up.len() == 3 {
        if let Some(c) = COUNTRIES.iter().find(|c| c.1 == up) {
            return Some(c.0);
        }
    }
    COUNTRIES.iter().find(|c| norm(c.2) == n).map(|c| c.0)
}

/// Country choices for a random draw (inhabited countries and territories).
pub fn random_pool() -> impl Iterator<Item = &'static str> {
    COUNTRIES.iter().map(|c| c.0).filter(|c| !NOT_RANDOM.contains(c))
}

/// A random country code from a 0..1 value.
pub fn random_from(u: f64) -> &'static str {
    let pool: Vec<&str> = random_pool().collect();
    pool[((u.clamp(0.0, 0.999_999) * pool.len() as f64) as usize).min(pool.len() - 1)]
}

/// Stable country for a login without a profile when no randomness is available (bots use this).
pub fn stable_for(login: &str) -> &'static str {
    let h = crate::livery::fnv1a(&format!("flag:{}", login.to_ascii_lowercase()));
    random_from((h % 1_000_000) as f64 / 1_000_000.0)
}

/// The country to use for a joined driver: `!join <country>` beats the saved profile, which beats a random pick.
pub fn resolve(chat_choice: Option<&str>, profile: Option<&str>, random: &str) -> String {
    chat_choice.or(profile.filter(|p| is_code(p))).unwrap_or(random).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_search() {
        assert!(matches("US", ""));
        assert!(matches("US", "america"));
        assert!(matches("US", "Unit"));
        assert!(matches("GB", "england"));
        assert!(matches("DE", "deu"));
        assert!(matches("CI", "côte"));
        assert!(!matches("FR", "germany"));
    }

    #[test]
    fn table_is_sorted_and_complete() {
        assert!(COUNTRIES.windows(2).all(|w| w[0].0 < w[1].0));
        assert_eq!(COUNTRIES.len(), 249);
        for (_, a2) in ALIASES {
            assert!(is_code(a2), "{a2}");
        }
    }

    #[test]
    fn parses_codes_names_and_aliases() {
        for (t, want) in [
            ("USA", "US"), ("usa", "US"), ("US", "US"), ("us", "US"), ("United States", "US"), ("America", "US"), ("u.s.a", "US"),
            ("China", "CN"), ("CHN", "CN"), ("cn", "CN"), ("UK", "GB"), ("GB", "GB"), ("gbr", "GB"), ("Great Britain", "GB"),
            ("England", "GB"), ("united kingdom", "GB"), ("Netherlands", "NL"), ("Holland", "NL"), ("NLD", "NL"),
            ("germany", "DE"), ("DEU", "DE"), ("Deutschland", "DE"), ("México", "MX"), ("Brasil", "BR"), ("japan", "JP"),
            ("South Korea", "KR"), ("Korea", "KR"), ("ivory coast", "CI"), ("Côte d'Ivoire", "CI"), ("New Zealand", "NZ"),
            ("Türkiye", "TR"), ("Turkey", "TR"), ("czech republic", "CZ"), ("UAE", "AE"), ("Monaco", "MC"), ("  canada ", "CA"),
        ] {
            assert_eq!(parse(t), Some(want), "{t:?}");
        }
    }

    #[test]
    fn unknown_text_is_none() {
        for t in ["", "xx", "ZZZ", "narnia", "lol", "123", "atlantis city", &"a".repeat(80)] {
            assert_eq!(parse(t), None, "{t:?}");
        }
    }

    #[test]
    fn precedence_chat_then_profile_then_random() {
        assert_eq!(resolve(Some("JP"), Some("DE"), "FR"), "JP");
        assert_eq!(resolve(None, Some("DE"), "FR"), "DE");
        assert_eq!(resolve(None, None, "FR"), "FR");
        assert_eq!(resolve(None, Some("??"), "FR"), "FR", "a bad saved value falls back");
    }

    #[test]
    fn random_pool_excludes_uninhabited_and_names_resolve() {
        assert!(random_pool().all(|c| !NOT_RANDOM.contains(&c)));
        assert!(is_code(random_from(0.0)) && is_code(random_from(0.9999999)) && is_code(stable_for("someone")));
        assert_eq!(stable_for("Viewer"), stable_for("viewer"));
        assert_eq!(name("US"), Some("United States"));
        assert_eq!(alpha3("GB"), Some("GBR"));
    }
}
