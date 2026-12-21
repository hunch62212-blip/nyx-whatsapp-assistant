#!/usr/bin/env bash
# Packs the WhatsApp session and bot state (./data) plus settings (.env) to move the bot to another machine.
# API keys are deliberately NOT included: put them on the server yourself (see README). The archive still holds the live
# WhatsApp session: keep it private and delete it after restoring.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
out="bot-transfer-$(date +%Y%m%d-%H%M).tar.gz"
tar czf "$out" data .env docker-compose.yml
echo "created $out"
