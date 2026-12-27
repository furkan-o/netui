#!/usr/bin/env bash
# The discovery relay for shares between networks, end to end: the model
# writes the firewall config (test/discovery/plan.test.ts), fw4 compiles it,
# netui's firewall script writes avahi's config from it, and a phone on the
# LAN looks for a printer on an isolated IoT network over multicast DNS
# (test/discovery/run.sh, mdns.py), in the official OpenWrt rootfs image.
#
#   scripts/test-discovery.sh [image]
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
# Pinned like scripts/test-plugins.sh.
IMAGE=${1:-'openwrt/rootfs:x86-64-25.12.6@sha256:14401c04218c2e0da0448f099710ada2460636a92395f353351cc616cf3f67af'}
cd "$REPO"
npx --no-install vitest run --config test/discovery/vitest.config.ts >/dev/null
docker run --rm --privileged -v "$REPO:/src:ro" -v "$REPO/out/discovery:/out" "$IMAGE" sh /src/test/discovery/run.sh
