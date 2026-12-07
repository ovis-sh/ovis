### Added
- `OVIS_PROCESS_SCAN_MIN_MS` sets how long one Windows process-table read serves before the next
  starts (default 5 s); a PC with many panes can raise it to start fewer PowerShell/WMI scans.
