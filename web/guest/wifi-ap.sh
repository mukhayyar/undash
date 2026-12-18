#!/bin/sh
# undash WiFi: an access point for AGL to find, made of the second simulated radio.
#
# The kernel variant (kernel/agl.config) has mac80211_hwsim: two radios, wlan0 and wlan1, that
# hear each other, with no hardware. AGL's connman manages wlan0 like any WiFi card; this script
# turns wlan1 into an open access point "undash" with a DHCP server, so that a scan in AGL finds
# a network and connecting to it works. It hands out no gateway: internet stays on the wired link.
#
#   wifi-ap.sh prepare   before connman starts: keep connman's hands off wlan1
#   wifi-ap.sh start     start the access point (idempotent)
#   wifi-ap.sh status    one line: "no-radio" | "off" | "on stations=N"
set -u
RUN=/run/undash
SSID=undash
[ -e /sys/class/net/wlan1 ] || { echo no-radio; exit 0; }
case "${1:-status}" in
prepare)
	grep -q '^NetworkInterfaceBlacklist=.*wlan1' /etc/connman/main.conf 2>/dev/null ||
		sed -i 's/^NetworkInterfaceBlacklist=.*/&,wlan1,hwsim/' /etc/connman/main.conf
	;;
start)
	mkdir -p $RUN
	if ! [ -S $RUN/wpa-ap/wlan1 ]; then
		cat > $RUN/ap.conf <<E
ctrl_interface=$RUN/wpa-ap
network={
	ssid="$SSID"
	mode=2
	frequency=2437
	key_mgmt=NONE
}
E
		ip addr replace 192.168.77.1/24 dev wlan1
		wpa_supplicant -B -i wlan1 -D nl80211 -c $RUN/ap.conf -P $RUN/wpa-ap.pid >/dev/null || { echo "off: the access point did not start"; exit 1; }
	fi
	if ! [ -e $RUN/udhcpd.pid ] || ! kill -0 "$(cat $RUN/udhcpd.pid)" 2>/dev/null; then
		cat > $RUN/udhcpd.conf <<E
interface wlan1
start 192.168.77.10
end 192.168.77.50
option subnet 255.255.255.0
option lease 3600
lease_file $RUN/udhcpd.leases
pidfile $RUN/udhcpd.pid
E
		: > $RUN/udhcpd.leases
		udhcpd $RUN/udhcpd.conf
	fi
	"$0" status
	;;
status)
	if [ -S $RUN/wpa-ap/wlan1 ]; then
		n=$(wpa_cli -p $RUN/wpa-ap -i wlan1 list_sta 2>/dev/null | grep -c :)
		echo "on stations=$n"
	else
		echo off
	fi
	;;
esac
