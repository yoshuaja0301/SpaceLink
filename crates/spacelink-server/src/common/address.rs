//! Where an address leads: to this computer and the network at home, out into the
//! world, or to somewhere no request of this server has any business.
//!
//! Whoever connects to an address somebody typed asks here first, and then connects
//! to the very number that was judged. A name can lead elsewhere a moment later.
//! `server/address.mjs` is the same in Node, and
//! `server/testing/fixtures/addresses.json` is what both are held to.

use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use serde::Serialize;

use super::js::js_trim;

/// Where an address leads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Where {
    /// This computer, or the network at home.
    Own,
    Outside,
    /// Nowhere anybody should be sent.
    Never,
}

/// The old address inside one of the new kind (`::ffff:192.168.1.20`), or itself.
pub fn plain(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(new) => new.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        IpAddr::V4(_) => ip,
    }
}

pub fn where_to(ip: IpAddr) -> Where {
    match plain(ip) {
        IpAddr::V4(old) => old_leads(old),
        IpAddr::V6(new) => new_leads(new),
    }
}

/// Whether that is the computer this runs on.
pub fn on_this_computer(ip: IpAddr) -> bool {
    plain(ip).is_loopback()
}

fn old_leads(ip: Ipv4Addr) -> Where {
    let within = |a: u8, b: u8, c: u8, d: u8, bits: u32| {
        let network = u32::from(Ipv4Addr::new(a, b, c, d));
        (u32::from(ip) ^ network) >> (32 - bits) == 0
    };
    // Where some hosting companies hand a server its secrets, although the number
    // looks like any other. Before the networks at home: one is inside Tailscale's.
    if within(100, 100, 100, 200, 32) || within(168, 63, 129, 16, 32) {
        return Where::Never;
    }
    let is_home = within(127, 0, 0, 0, 8)
        || within(10, 0, 0, 0, 8)
        || within(172, 16, 0, 0, 12)
        || within(192, 168, 0, 0, 16)
        || within(100, 64, 0, 0, 10); // Tailscale
    if is_home {
        return Where::Own;
    }
    let is_nowhere = within(0, 0, 0, 0, 8)
        || within(169, 254, 0, 0, 16) // one cable only, and where most of those companies have their secrets
        || within(192, 0, 0, 0, 24)
        || within(192, 0, 2, 0, 24)
        || within(198, 51, 100, 0, 24)
        || within(203, 0, 113, 0, 24)
        || within(198, 18, 0, 0, 15)
        || within(224, 0, 0, 0, 3);
    if is_nowhere { Where::Never } else { Where::Outside }
}

fn new_leads(ip: Ipv6Addr) -> Where {
    let words = ip.segments();
    if ip == Ipv6Addr::LOCALHOST {
        return Where::Own;
    }
    // Secrets again.
    if words == [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254] || words == [0xfd20, 0xce, 0, 0, 0, 0, 0, 0x254] {
        return Where::Never;
    }
    if words[0] & 0xfe00 == 0xfc00 {
        return Where::Own;
    }
    // Only this part of the new addresses is given to anybody.
    if words[0] & 0xe000 != 0x2000 {
        return Where::Never;
    }
    // Old bridges, behind which there is an old address nobody has judged, and examples.
    let is_bridge = words[0] == 0x2002 || (words[0] == 0x2001 && words[1] < 0x200);
    let is_example = (words[0] == 0x2001 && words[1] == 0xdb8) || (words[0] == 0x3fff && words[1] < 0x1000);
    if is_bridge || is_example { Where::Never } else { Where::Outside }
}

/// Where a name leads now, in the order the system gives, each number once. A name
/// nobody knows leads nowhere, and an address to itself.
pub async fn looked_up(host: &str) -> Vec<(IpAddr, Where)> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return judged([ip]);
    }
    match tokio::net::lookup_host((host, 0)).await {
        Ok(found) => judged(found.map(|at| at.ip())),
        Err(_) => Vec::new(),
    }
}

/// Each of these once, with where it leads.
fn judged(found: impl IntoIterator<Item = IpAddr>) -> Vec<(IpAddr, Where)> {
    let mut each: Vec<(IpAddr, Where)> = Vec::new();
    for ip in found.into_iter().map(plain) {
        if !each.iter().any(|(known, _)| *known == ip) {
            each.push((ip, where_to(ip)));
        }
    }
    each
}

/// What is wrong with an address somebody typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wrong {
    /// It is not written like one.
    Form,
    /// It is one, and not at home.
    Place,
}

/// The address of a program on one's own PC. It is shown as it is kept:
/// `http://192.168.1.20:11434`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Address {
    pub secure: bool,
    /// A name, or a number without the brackets of the new ones.
    pub host: String,
    pub port: u16,
}

impl Address {
    /// As somebody typed it.
    ///
    /// Held to its form before anything reads it as an address: most readers take
    /// `2130706433`, `0177.0.0.1` and a line break in the middle for something, and
    /// nobody types those on purpose.
    pub fn typed(typed: &str) -> Result<Address, Wrong> {
        let typed = js_trim(typed).to_lowercase();
        let (secure, rest) = match (typed.strip_prefix("http://"), typed.strip_prefix("https://")) {
            (Some(rest), _) => (false, rest),
            (_, Some(rest)) => (true, rest),
            _ => return Err(Wrong::Form),
        };
        let (rest, end) = rest.find('/').map_or((rest, ""), |at| rest.split_at(at));
        if !matches!(end, "" | "/" | "/v1" | "/v1/") {
            return Err(Wrong::Form);
        }
        // A number, or else a name.
        let (host, after): (Result<IpAddr, &str>, &str) = match rest.strip_prefix('[') {
            Some(inside) => {
                let (inside, after) = inside.split_once(']').ok_or(Wrong::Form)?;
                let ip: Ipv6Addr = inside.parse().map_err(|_| Wrong::Form)?;
                (Ok(ip.into()), after)
            }
            None => {
                let (name, after) = rest.split_at(rest.find(':').unwrap_or(rest.len()));
                (name.parse::<Ipv4Addr>().map(IpAddr::V4).map_err(|_| name), after)
            }
        };
        let port = match after.strip_prefix(':') {
            Some(digits) if (1..=5).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit()) => {
                digits.parse::<u16>().ok().filter(|port| *port > 0).ok_or(Wrong::Form)?
            }
            None if after.is_empty() => usual_port(secure),
            _ => return Err(Wrong::Form),
        };
        let host = match host {
            Ok(ip) if where_to(ip) != Where::Own => return Err(Wrong::Place),
            Ok(ip) => plain(ip).to_string(),
            Err(name) if is_name(name) => name.to_string(),
            Err(_) => return Err(Wrong::Form),
        };
        Ok(Address { secure, host, port })
    }

    /// The host as it stands in an address and in a request, with the port behind
    /// it when it is not the usual one.
    pub fn authority(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        if self.port == usual_port(self.secure) { host } else { format!("{host}:{}", self.port) }
    }
}

impl fmt::Display for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "http{}://{}", if self.secure { "s" } else { "" }, self.authority())
    }
}

fn usual_port(secure: bool) -> u16 {
    if secure { 443 } else { 80 }
}

/// Of small letters.
fn is_name(name: &str) -> bool {
    let is_part = |part: &str| {
        (1..=63).contains(&part.len())
            && part.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
            && !part.starts_with('-')
            && !part.ends_with('-')
    };
    // A name that ends in a number is an address to whoever looks it up.
    let is_number = |part: &str| {
        part.bytes().all(|b| b.is_ascii_digit())
            || part.strip_prefix("0x").is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    name.len() <= 253 && name.split('.').all(is_part) && !name.rsplit('.').next().is_some_and(is_number)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../../server/testing/fixtures/addresses.json")).unwrap()
    }

    fn of<'a>(cases: &'a Value, name: &str) -> &'a Vec<Value> {
        let list = cases[name].as_array().unwrap();
        assert!(!list.is_empty(), "no cases for {name}");
        list
    }

    fn own(found: &[(IpAddr, Where)]) -> Vec<String> {
        found.iter().filter(|(_, leads)| *leads == Where::Own).map(|(ip, _)| ip.to_string()).collect()
    }

    fn answers(list: &Value) -> Vec<(IpAddr, Where)> {
        judged(list.as_array().unwrap().iter().filter_map(|ip| ip.as_str().unwrap().parse().ok()))
    }

    #[test]
    fn a_typed_address_is_kept_in_one_way_or_refused_with_a_reason() {
        for case in of(&cases(), "typed") {
            let about = &case["about"];
            match Address::typed(case["typed"].as_str().unwrap()) {
                Ok(address) => {
                    assert_eq!(case["kept"], address.to_string(), "{about}");
                    assert_eq!(case["host"], address.host, "{about}");
                    assert_eq!(case["port"], address.port, "{about}");
                }
                Err(wrong) => {
                    assert_eq!(case["kept"], Value::Null, "{about}");
                    assert_eq!(case["say"], if wrong == Wrong::Form { "form" } else { "place" }, "{about}");
                }
            }
        }
    }

    #[test]
    fn home_the_world_and_nowhere_are_told_apart() {
        for case in of(&cases(), "places") {
            let text = case["ip"].as_str().unwrap();
            // What cannot be read as an address leads nowhere.
            let leads = text.parse().map_or(Where::Never, where_to);
            assert_eq!(serde_json::to_value(leads).unwrap(), case["where"], "{}: {text}", case["about"]);
        }
    }

    #[test]
    fn of_what_a_name_leads_to_each_number_is_judged_once() {
        for case in of(&cases(), "names") {
            assert_eq!(case["tried"], serde_json::json!(own(&answers(&case["answers"]))), "{}", case["about"]);
        }
        for case in of(&cases(), "changes") {
            for (looked, tried) in of(case, "looked").iter().zip(of(case, "tried")) {
                assert_eq!(*tried, serde_json::json!(own(&answers(looked))), "{}", case["about"]);
            }
        }
    }

    #[tokio::test]
    async fn an_address_leads_to_itself_and_a_name_nobody_knows_nowhere() {
        assert_eq!(looked_up("192.168.1.20").await, [("192.168.1.20".parse().unwrap(), Where::Own)]);
        assert_eq!(looked_up("::ffff:7f00:1").await, [("127.0.0.1".parse().unwrap(), Where::Own)]);
        assert_eq!(looked_up("no such name").await, []);
        let here = looked_up("localhost").await;
        assert!(!here.is_empty() && here.iter().all(|(ip, _)| on_this_computer(*ip)), "{here:?}");
    }
}
