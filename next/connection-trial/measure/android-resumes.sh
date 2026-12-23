#!/bin/bash
# Leaves the app and comes back so many times, as a person does, with an answer each time. The numbers end up on the
# page and in the phone's log on the PC. Usage: ANDROID_SERIAL=... android-resumes.sh TIMES
app=sh.ovis.trial.connection
adb shell "for i in \$(seq $1); do input keyevent HOME; sleep 0.7; am start -n $app/.MainActivity > /dev/null; sleep 1.3; done"
