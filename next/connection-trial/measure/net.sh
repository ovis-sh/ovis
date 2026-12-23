#!/bin/sh
# One phone in bad networks. Runs inside a throwaway privileged container (iproute2, nftables, coreutils), so nothing of the
# machine's own network is touched. Usage: net.sh SCENARIO CODE; the folder /trial holds the phone program.
#
# The phone has two ways out: "wifi" (a NAT that keeps ports) and "cell" (a NAT with a new port for every destination,
# 80 ms more, 1 % loss). It sends one answer a second for 40 s while the network changes under it.
set -e
name=$1 code=$2 dir=/trial/run/$1
rm -rf "$dir"; mkdir -p "$dir"
for w in "wifi 1" "cell 2"; do
  set -- $w
  ip link add "r$1" type veth peer name "$1"
  ip addr add "10.$2.0.1/24" dev "r$1"; ip link set "r$1" up
done
ip netns add phone
ip netns exec phone ip link set lo up
for w in "wifi 1" "cell 2"; do
  set -- $w
  ip link set "$1" netns phone
  ip netns exec phone ip addr add "10.$2.0.2/24" dev "$1"
done
echo 1 > /proc/sys/net/ipv4/ip_forward
nft -f - <<N
table ip lab {
  chain nat {
    type nat hook postrouting priority 100;
    ip saddr 10.1.0.0/24 oifname eth0 masquerade
    ip saddr 10.2.0.0/24 oifname eth0 masquerade fully-random
  }
  chain forward { type filter hook forward priority 0; }
}
N
P() { ip netns exec phone "$@"; }
slow() { P tc qdisc replace dev "$1" root netem $2; tc qdisc replace dev "r$1" root netem $2; }
slow cell "delay 40ms 8ms loss 1%"
on() { P ip link set "$1" up; P ip route replace default via "10.$2.0.1"; }
off() { P ip link set "$1" down; }
wifi() { on wifi 1; off cell; }
cell() { on cell 2; off wifi; }
mark() { echo "{\"At\":\"$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)\",\"Mark\":\"$1\"}" | tee -a "$dir/marks.jsonl"; }

wifi
case $name in cell*) cell ;; esac
[ "$name" = noudp ] && nft add rule ip lab forward meta l4proto udp drop
case $name in bad*) slow wifi "delay 150ms 40ms loss 5%" ;; esac
case $name in awful*) slow wifi "delay 300ms 80ms loss 15%" ;; esac

# Another program in the same network, for comparison: RUN="..." net.sh bad
if [ -n "$RUN" ]; then
  mkdir -p /etc/netns/phone; echo "nameserver 127.0.0.1" > /etc/netns/phone/resolv.conf # a phone keeps names it has looked up
  P dnsmasq --no-resolv --server=1.1.1.1 --min-cache-ttl=3600
  P sh -c "$RUN" 2>&1 | tee "$dir/out.txt"
  exit
fi
mkfifo "$dir/in"
P /trial/phone -dir "$dir" < "$dir/in" > "$dir/out.txt" 2>&1 &
exec 3> "$dir/in"
say() { echo "$1" >&3; }
say "network wifi"; say "scan $code"; say resume; sleep 4
mark start
case $name in *resumes*) say "trial ${TIMES:-20}" ;; *) say "send 40" ;; esac
# The system tells an app about a new network; the "silent" scenarios are the same without that.
case $name in
  switch) sleep 10; cell; say "network cell"; mark back; sleep 15; wifi; say "network wifi"; mark back; sleep 15 ;;
  silentswitch) sleep 10; cell; mark back; sleep 15; wifi; mark back; sleep 15 ;;
  gap*) sleep 10; off wifi; say "network none"; mark gone; sleep 10; on wifi 1; say "network wifi"; mark back; sleep 20 ;;
  silentgap*) sleep 10; off wifi; mark gone; sleep 10; on wifi 1; mark back; sleep 20 ;;
  norelay) sleep 10; nft add rule ip lab forward ip daddr "${RELAY_IP:-172.238.7.124}" drop; mark "relay gone"; sleep 30 ;;
  *resumes*) say state; until grep -q goroutines "$dir/out.txt"; do sleep 1; done ;;
  *) sleep 40 ;;
esac
sleep 12
mark end
say state; exec 3>&-
sleep 2
tail -1 "$dir/out.txt"
