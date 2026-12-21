//! The addresses other PCs can use to reach this one when it shares its notes.

use std::net::Ipv4Addr;

use serde::Serialize;

/// One address to show in the settings window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareAddress {
    /// What the reader pastes on the other PC: `http://<ip>:<port>`.
    pub url: String,
    /// A Tailscale address (100.64.0.0/10): it works from outside the home
    /// network, for PCs on the same tailnet.
    pub tailscale: bool,
}

/// Whether `ip` is in 100.64.0.0/10, the carrier-grade NAT block Tailscale
/// gives its devices addresses from.
pub fn is_tailscale(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}

/// The addresses to show for `ips`, in order: every IPv4 address that is not
/// loopback or unspecified, once each, as `http://<ip>:<port>`. Tailscale
/// addresses are labelled, not hidden: they are how a PC away from home
/// reaches this one.
pub fn share_addresses(ips: impl IntoIterator<Item = Ipv4Addr>, port: u16) -> Vec<ShareAddress> {
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for ip in ips {
        if ip.is_loopback() || ip.is_unspecified() || seen.contains(&ip) {
            continue;
        }
        seen.push(ip);
        out.push(ShareAddress { url: format!("http://{ip}:{port}"), tailscale: is_tailscale(ip) });
    }
    out
}

/// This PC's addresses, for `port`, read from its network interfaces now.
pub fn this_pc_addresses(port: u16) -> Vec<ShareAddress> {
    share_addresses(spacelink_server::config::runtime::local_ipv4_addresses(), port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tailscale_is_exactly_100_64_slash_10() {
        assert!(is_tailscale(Ipv4Addr::new(100, 64, 0, 1)));
        assert!(is_tailscale(Ipv4Addr::new(100, 101, 102, 103)));
        assert!(is_tailscale(Ipv4Addr::new(100, 127, 255, 254)));
        assert!(!is_tailscale(Ipv4Addr::new(100, 63, 255, 255)));
        assert!(!is_tailscale(Ipv4Addr::new(100, 128, 0, 1)));
        assert!(!is_tailscale(Ipv4Addr::new(192, 168, 1, 20)));
        assert!(!is_tailscale(Ipv4Addr::new(10, 100, 64, 1)));
    }

    #[test]
    fn every_outside_address_is_listed_once_with_the_port() {
        let ips = [
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::new(192, 168, 1, 20),
            Ipv4Addr::UNSPECIFIED,
            Ipv4Addr::new(100, 90, 1, 2),
            Ipv4Addr::new(127, 0, 1, 1),
            Ipv4Addr::new(192, 168, 1, 20),
            Ipv4Addr::new(10, 0, 0, 5),
        ];
        assert_eq!(
            share_addresses(ips, 4899),
            vec![
                ShareAddress { url: "http://192.168.1.20:4899".into(), tailscale: false },
                ShareAddress { url: "http://100.90.1.2:4899".into(), tailscale: true },
                ShareAddress { url: "http://10.0.0.5:4899".into(), tailscale: false },
            ]
        );
    }

    #[test]
    fn no_addresses_is_an_empty_list() {
        assert!(share_addresses([Ipv4Addr::LOCALHOST], 4899).is_empty());
    }
}
