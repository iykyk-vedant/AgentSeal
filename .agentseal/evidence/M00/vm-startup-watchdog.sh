#!/bin/bash
set -eu
systemd-run --unit=agentseal-m00-expire --on-active=90m /usr/sbin/poweroff