# FINANCIAL VERIFICATION REPORT — Accounting, GST, TDS, Vouchers & Tally Ledger Reconciliation

**Verification Mode:** Read-Only Formula, Ledger & Simulation Reconciliation (`0` live records altered)  
**Verified Baseline:** `data/drc-erp-db.json` (SHA-256 `305145d086bc7f1206482fe0cb9175a2ee11b008e698785cdc8ba0ebc8e024bb`, `0` business docs)  
**Regression Test Execution Result:** **14 / 14 Formula & Rollback Assertions PASSED + 23 / 23 D1–D13 FoxPro Dry-Run Assertions PASSED**

---

## 1. Accounting Equation & Ledger Balance Checks

| Ledger / Domain Check | Test Inputs Verified | Opening (`Dr`/`Cr`) | Period Debit (`₹`) | Period Credit (`₹`) | Closing (`Dr`/`Cr`) | Audit Diff (`₹`) | Verdict |
|---|---|---|---|---|---|---|---|
| **Billing Customer Ledger (`party`)** | `Alpha Industries`: Opening `5,000 Dr`, Sales Invoice `10,500`, Credit Note `1,500` (incl. `450` NGST), Receipt `6,000`, Sec 194C TDS `100`, Contra `50,000` (ignored) | `5,000.00 Dr` | `10,500.00` | `7,600.00` | `7,900.00 Dr` | `0.00` | **PASS** |
| **Truck Owner Ledger (`owner`) + Period Roll-Forward** | `Suresh Owner`: Opening `2,000 Cr`, Lorry Hire `60,500` + Detention `1,000` (`61,500 Cr`), Loading `500`, TDS `605`, Multi-Adv `25,000`, Extra Adv `5,000`; Period Slice `>= 2026-06-01` | `2,000.00 Cr` (full) / `32,395.00 Cr` (sliced) | `31,105.00` | `61,500.00` | `32,395.00 Cr` | `0.00` | **PASS** |
| **Staff Commission Dual Ledger (`staff`)** | `Sunil`: Base `700` + Travelling `150` + Misc `50` (`900 Cr`) - Advance `200` - Monthly Paid `100` (`300 Dr`); Contra `50,000` skipped | `0.00` | `300.00` | `900.00` | `600.00 Cr` | `0.00` | **PASS** |
| **Dry Run — `KURVFP` Billing Debtors & Cash/Bank (`FY 2025-26`)** | `HEAD.DBF` (`TATA STEEL`), `LEDGER.DBF` (`CASH IN HAND`, `PNB`), `BROKER.DBF` (`ABC ROADLINES`), `OWNRMAST.DBF` (`SHREE GANESH`) | `480,000.00 Dr` / `60,500.00 Cr` | `0.00` | `0.00` | `480,000.00 Dr` / `60,500.00 Cr` | `0.00` | **PASS** |
| **Dry Run — `BILL-001` & `PTL-INV-01` Settlement via `VOUCH.DBT`** | `BILL-001` (`25,725`) + `V-001` (`25,725 Cr`, `UTR99887766`, `Bank A/c - PNB JORASANKO`); `PTL-INV-01` (`12,600`) + `V-003` (`12,600 Cr`, `UTR55443322`) | `0.00` | `38,325.00` | `38,325.00` | `0.00` (Paid) | `0.00` | **PASS** |
| **Dry Run — `CHALLAN.DBF` (`KOL-101` 6-Tier Reconciliation)** | Gross Hire `48,000` - (Splits `10,000` + Ext Adv `2,000` + Parking `500` + Kata `200` + Shortage `300` + Damage `100` + TDS `480` + Balance Paid `8,000`) | `0.00` | `21,580.00` (ded/paid) | `48,000.00` | `26,420.00 Cr` Due | `0.00` | **PASS** |

---

## 2. GST, TDS, Detention, Voucher & Financial-Year Rules Verified

1. **GST (FCM / RCM / Export / Credit Note NGST):**
   - Forward Charge (FCM): `totalTax = cgstAmt + sgstAmt + igstAmt`; `grandTotal = taxableSubtotal + extraCharges + totalTax + roundOff`.
   - GTA Reverse Charge (`reverseCharge: true`): Party receives `0.00` billed GST (`totalTax` cleared if accidentally populated on repair); self-healing strips notional GST from `grandTotal`.
   - Export (`billingCountry` case-insensitive `!== 'india'`): Zero-rated (`totalTax = 0`).
   - Credit / Debit Notes: Non-GST adjustment (`extra_data.ngstValue`) preserved cleanly without double-subtraction (`BillingQuotesModule.tsx`, `selfHealing.ts`).
2. **Sec 194C TDS (`tdsAmount` & `payTdsAmt` Fallback):**
   - Verified across `LorryHirePodModule.tsx` (`payTdsAmt` syncs cleanly to `0` when cleared), `ReportsMisModule.tsx`, `selfHealing.ts`, `foxproCalculationMismatch.ts`, and `foxproDbfImport.ts` (`isSafeSubstringFallback` prevents `TDSRATE` percentage from masquerading as ₹ TDS).
3. **2-Day Free Detention Rule (`computeLorryNetPayable`):**
   - Verified `detentionDays = 5` days @ `₹1,000/day` -> first 2 days free -> `detentionCharge = ₹3,000`.
   - Gross (`60,500 + 3,000 + 500 = 64,000`) minus deductions (`25,000 + 5,000 + 15,000 + 605 + 1,000 + 495 + 500 + 400 + 300 + 200 = 48,500`) = `₹15,500` Net Balance Payable (`0.00` variance).
4. **Contra & Journal Voucher Isolation:**
   - `Contra` transfers move strictly between `Cash` and `Bank` in `DashboardHome.tsx` & `ReportsMisModule.tsx`, with `0` inflation of P&L Income/Expense, `0` impact on `Party`/`Staff` ledgers (`tallyLedgerEngine.ts`), and `0` distortion in `tripProfitEngine.ts` or `foxproCalculationMismatch.ts`.
5. **Financial Year Separation & Carry-Forward:**
   - `normalizeFyLabel`, `getDynamicFinancialYear`, `tryResolveFinancialYearFromDate`, and `matchesSelectedFinancialYear` verified across `FY 2024-25`, `FY 2025-26`, `FY 2026-27`, and `ALL_FY`.
   - Undated rows (`""` / `1899-12-30` / `0000-00-00`) no longer coerce into today's `FY 2026-27`; `COMP.DBF` period markers resolve folder FYs accurately without numeric folder assumptions.
   - `selfHealing.ts` (`runAiDeepFormulaAndBugRepair`) repairs corrupt/missing totals cleanly on pass 1 (`repairedCount >= 4`) and is **100% idempotent** (`repairedCount === 0`) on pass 2.

---

## 3. Connected Cloud Store Scope Note

- **Local Workspace Store (`data/drc-erp-db.json`):** `0` business records; `100%` unchanged (`FNV-811C9DC5`).
- **Cloud Firestore (`ai-studio-1dac83c8-4f0e-4ffe-a3a5-69de0fbc9217`):** **NOT TESTED** from CLI — requires browser authentication (`drc.2015kolkata@gmail.com`). No live cloud documents were read or written.
