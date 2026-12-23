# Connection trial

One scan, connected from anywhere, with nothing of Ovis in it. It shows whether [Tailcat](https://github.com/tailscale/tailcat)
can carry phones to a PC. It is a trial: it lives on the branch `trial/connection` and does not go into main.

- `pc/`, `cmd/pc`: the program on the PC. It shows a code, lets that one phone in and offers one local address
  (`-to 127.0.0.1:PORT`) with the header `Ovis-Device`, which names the phone by the key the tunnel proved.
- `phone/`: the phone's half, the same for both apps. `cmd/phone` runs it without a phone.
- `iroh/`: the same connection over [iroh](https://github.com/n0-computer/iroh), to compare the two on Linux. Codes that
  begin with `ovis2` use it: `iroh/build.sh`, `./build.sh OUT iroh`, then `OUT/pc -iroh`. The phone apps leave it out.
- `page/`: the one page both apps show. `android/`, `ios/`: a thin shell each, with camera, notification and network changes.
- `test/`: what the connection promises. `measure/`: the scripts behind the numbers in the report.

```sh
go run ./cmd/pc          # shows the code; Enter shows another one
go test ./test
android/build.sh         # the APK lands in android/app/build/outputs/apk/release
ios/build.sh             # on a Mac, then open ios/ConnectionTrial.xcodeproj
```
