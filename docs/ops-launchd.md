# Launchd Operation (macOS)

Service label: `dev.onevcat.meowhook`

## Install / update

```bash
cd /Users/onevcat/Projects/MeowHook
npm run build
./scripts/install-launchd.sh
```

## Check status

```bash
launchctl print "gui/$(id -u)/dev.onevcat.meowhook" | rg "state =|pid =|last exit code"
curl -s http://127.0.0.1:4310/healthz
```

## Restart

```bash
launchctl kickstart -k "gui/$(id -u)/dev.onevcat.meowhook"
```

## Logs

```bash
tail -f ~/Library/Logs/meowhook.out.log ~/Library/Logs/meowhook.err.log
```

## Remove

```bash
launchctl bootout "gui/$(id -u)" ~/Library/LaunchAgents/dev.onevcat.meowhook.plist
rm -f ~/Library/LaunchAgents/dev.onevcat.meowhook.plist
```
