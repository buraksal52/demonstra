#!/bin/sh
# Starts as root only to install the egress firewall in this container's network namespace,
# then drops to an unprivileged user with no capabilities. If the firewall cannot be installed, nothing starts.
set -eu

if [ "$(id -u)" != "0" ]; then
  echo '{"event":"startup_refused","reason":"the entrypoint must start as root to install the egress firewall"}'
  exit 1
fi

# Everything that is not a public unicast address (kept in step with src/security/address.ts).
BLOCKED4="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 168.63.129.16/32"

iptables -F OUTPUT
iptables -A OUTPUT -o lo -j ACCEPT
# Replies on connections made to us (the reverse proxy) are allowed; new outbound connections are filtered.
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
for server in $(awk '/^nameserver/ && $2 !~ /:/ {print $2}' /etc/resolv.conf); do
  iptables -A OUTPUT -d "$server" -p udp --dport 53 -j ACCEPT
  iptables -A OUTPUT -d "$server" -p tcp --dport 53 -j ACCEPT
done
for range in $BLOCKED4; do iptables -A OUTPUT -d "$range" -j REJECT; done
iptables -A OUTPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
iptables -A OUTPUT -j REJECT

if [ -f /proc/net/if_inet6 ]; then
  ip6tables -F OUTPUT
  ip6tables -A OUTPUT -o lo -j ACCEPT
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  for range in 2001::/23 2001:db8::/32 2002::/16 3fff::/20; do ip6tables -A OUTPUT -d "$range" -j REJECT; done
  ip6tables -A OUTPUT -d 2000::/3 -p tcp -m multiport --dports 80,443 -j ACCEPT
  ip6tables -A OUTPUT -j REJECT
fi
echo '{"event":"egress_firewall_installed"}'

exec setpriv --reuid=pwuser --regid=pwuser --init-groups --inh-caps=-all --bounding-set=-all --no-new-privs \
  /bin/sh -c 'mkdir -p "$HOME" && exec "$@"' sh "$@"
