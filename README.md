# MotorStock ERP — NGEF (Hubli) Ltd.

Motor Manufacturing Inventory & Order-to-Production ERP Dashboard (`v6.0`).

## Stack
- **Backend:** Node.js 20 LTS, Express 5, SQLite (`better-sqlite3`, WAL mode), Multer, Nodemailer
- **Frontend:** Single-page HTML/JS dashboard ([motor-stock-dashboard.html](motor-stock-dashboard.html))
- **Port:** `8080` (LAN-accessible on static IP)

## Workflow
1. **Marketing:** Books client Motor Orders (with per-order editable BOM); system tags available stock (never negative) and records shortfalls.
2. **Procurement:** Generates Purchase Proposals (Form 8077) from order shortfalls or creates standalone **General Purchase Proposals** for non-motor items, records up to 3 optional supplier quotes, and raises **Purchase Orders (PO)** immediately.
3. **MD:** Signs Purchase Proposals (Form 8077) and Work Orders (Form 8267) for documentation.
4. **Stores:** Records Goods Receipts against POs and general Stock-In entries (with 45-day payment reminders).
5. **Production & Shop Floor:** Marketing issues/splits Work Orders (Form 8267) with motor specs; departments log handovers (`MKT → D&D → PSC → W/S → P&P → A/S → QST`) and print Form 8267.

## Quick Start
```bash
npm install
node server.js
```
Open `http://localhost:8080/motor-stock-dashboard.html`.

## Production Deployment (Windows Server PC)
Run PowerShell **as Administrator** in `E:\MotorStock`:
```powershell
.\INSTALL_SERVICE.ps1
```
This opens TCP port `8080` on the LAN firewall, registers `MotorStockERP` to auto-start on boot, and schedules a daily backup (`BACKUP.bat`).

## Security Notes
`auth.json`, `alert-config.json`, `*.db*`, `uploads/`, `backups/`, and `node_modules/` are excluded via `.gitignore`. Never commit credentials or database files.
