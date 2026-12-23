#!/bin/bash
# Leaves the app and comes back so many times, as a person does. The system says when the app has really stopped; coming
# back earlier would measure nothing. The numbers end up on the page and in the phone's log on the PC.
# Usage: ANDROID_SERIAL=... android-resumes.sh TIMES
app=sh.ovis.trial.connection
adb shell "for i in \$(seq $1); do
  input keyevent HOME
  until dumpsys activity $app/.MainActivity | grep -q 'mStopped=true'; do sleep 0.1; done
  sleep 0.5; am start -n $app/.MainActivity > /dev/null 2>&1; sleep 1.5
done"
