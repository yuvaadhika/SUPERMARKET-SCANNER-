# SmartMart Supermarket — Offline QR Attendance & 3-Month Backup App

A pure browser **Offline-First Web & Mobile App (PWA)** that runs **directly by opening `index.html`** — no server, no Python, no Node.js setup required.

## Key Features
- **Runs Directly from `index.html`**: Double-click `index.html` on any computer or host on GitHub Pages.
- **Download / Install Offline App**: Click the **Download App** icon button in the app bar to install it onto Android, iOS, or Windows Desktop as a standalone offline app.
- **Staff Registration & QR ID Cards**: Register staff details, duty shift timings, and photos, then print or download QR ID cards (QR encodes only the Employee ID).
- **Counter 2D QR & Camera Scanner**: First scan marks **IN**, second valid scan marks **OUT**, third marks **IN**, with duplicate accidental scan guard and automatic **ON TIME / LATE** detection.
- **3-Month Attendance Storage & Auto Backups**: Permanently saves all staff IN/OUT logs in browser IndexedDB, creates automatic daily snapshots (100+ days / 3+ months retention), and supports 1-click JSON backup export & restore.
- **Excel & PDF Reports**: Export Daily, Weekly, Monthly, 3-Month IN/OUT History, Late Arrival, and Absent & Working Hours reports directly to `.xlsx` and `.pdf`.

## Default Owner Login
- **Username**: `owner`
- **Password**: `admin123` (change anytime inside **Backups & Setup**)
- **Counter Scanner Kiosk**: Click **Open Counter QR Scanner** directly on the login screen without logging in as owner.
