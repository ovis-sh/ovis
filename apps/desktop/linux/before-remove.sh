#!/bin/bash

# Removing the package stops no herdr-core server (README.md "Removing the app"): hc has no stop bound to one core,
# so a stop could reach a core another client started on the session, and ending the core's own process is no stop,
# as the holder of its terminals starts a core again. It only says so; hc is asked nothing.
[ "$1" = remove ] || exit 0
echo "Ovis: removing the app stops no herdr-core server: the terminals and agents in it keep running. Stopping it is a separate step of your own (README.md of the desktop app, \"Removing the app\")."
exit 0
