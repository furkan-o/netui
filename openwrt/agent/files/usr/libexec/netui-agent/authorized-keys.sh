# Shared locked, symlink-safe, newline-safe updater for root's authorized_keys.
# Sourced by gateway-key and restore.sh (which keeps a copy in /etc/netui-agent/before).

NETUI_AK_FILE=/etc/dropbear/authorized_keys
NETUI_AK_MARK=netui-gateway
NETUI_AK_MARKED="^ssh-ed25519 [A-Za-z0-9+/]+=* $NETUI_AK_MARK[[:space:]]*\$"

# Print the resolved authorized_keys path and set NETUI_AK_LINKED if symlinked.
netui_resolve_authorized_keys() {
	NETUI_AK_TARGET="$NETUI_AK_FILE"
	NETUI_AK_LINKED=
	if [ -L "$NETUI_AK_FILE" ]; then
		NETUI_AK_LINKED=1
		NETUI_AK_TARGET=$(readlink -f "$NETUI_AK_FILE" 2>/dev/null) || return 1
		[ -n "$NETUI_AK_TARGET" ] || return 1
	fi
	return 0
}

# Remove any existing netui-gateway line and optionally append `$1` + comment.
netui_update_authorized_keys() {
	new_key="$1"
	netui_resolve_authorized_keys || return 1
	target="$NETUI_AK_TARGET"
	if [ -z "$new_key" ]; then
		[ -f "$target" ] || return 0
		grep -q -E "$NETUI_AK_MARKED" "$target" || return 0
	fi
	umask 077
	lock=/var/run/netui-gateway-key.lock
	i=0
	while ! mkdir "$lock" 2>/dev/null; do
		i=$((i + 1))
		[ "$i" -ge 20 ] && return 1
		sleep 1
	done
	tmp="$target.netui.$$"
	kept=0
	if [ -f "$target" ]; then
		kept=$(grep -c -v -E "$NETUI_AK_MARKED" "$target")
	fi
	# A file that could not be read has no count: it stays as it is.
	case "$kept" in
		'' | *[!0-9]*) rmdir "$lock" 2>/dev/null; return 1 ;;
	esac
	: >"$tmp" || { rmdir "$lock" 2>/dev/null; return 1; }
	if [ "$kept" -gt 0 ]; then
		grep -v -E "$NETUI_AK_MARKED" "$target" >>"$tmp" || { rm -f "$tmp"; rmdir "$lock" 2>/dev/null; return 1; }
		# Ensure trailing newline before appending a new key.
		[ -s "$tmp" ] && [ -n "$(tail -c 1 "$tmp")" ] && printf '\n' >>"$tmp"
	fi
	if [ -n "$new_key" ]; then
		printf '%s %s\n' "$new_key" "$NETUI_AK_MARK" >>"$tmp" || { rm -f "$tmp"; rmdir "$lock" 2>/dev/null; return 1; }
		kept=$((kept + 1))
	fi
	# Every line must have arrived: a full disk must not truncate existing keys.
	[ "$(wc -l <"$tmp")" -eq "$kept" ] || { rm -f "$tmp"; rmdir "$lock" 2>/dev/null; return 1; }
	if [ -f "$target" ] && cmp -s "$tmp" "$target"; then
		rm -f "$tmp"
		rmdir "$lock" 2>/dev/null
		return 0
	fi
	# Nothing left: remove an unlinked empty file.
	if [ "$kept" -eq 0 ] && [ -z "$NETUI_AK_LINKED" ]; then
		rm -f "$tmp" "$target"
		rmdir "$lock" 2>/dev/null
		return 0
	fi
	chmod 600 "$tmp" && mv -f "$tmp" "$target"
	rc=$?
	[ "$rc" -eq 0 ] || rm -f "$tmp"
	rmdir "$lock" 2>/dev/null
	return $rc
}
