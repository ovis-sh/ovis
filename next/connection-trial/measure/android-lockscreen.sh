#!/bin/bash
# Answers with the app's process gone and the screen locked, so many times: what a tapped button on the lock screen
# sets off, without the tapping. Needs an emulator with root and a paired app. Usage: ANDROID_SERIAL=... android-lockscreen.sh TIMES
app=sh.ovis.trial.connection
adb shell "input keyevent HOME; input keyevent 223; sleep 2; for i in \$(seq $1); do
  su 0 kill -9 \$(pidof $app); sleep 1.5
  su 0 am broadcast -n $app/.Question -d answer:yes > /dev/null; sleep 3
  dumpsys notification --noredact | grep -m1 -o 'android.text=String ([^)]*)'
done"
