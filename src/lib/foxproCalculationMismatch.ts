import {
  AutoCollectedOldDataResult,
  CalculationAuditCategory,
  CalculationCategoryAuditSummary,
  CalculationMismatchEvidenceEntry,
  FormulaComparisonSpec,
} from './foxproDbfImport';
import {
  ConsignmentNote,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
} from '../types/erp';

export type Step27MetricKey =
  | 'Totals'
  | 'Balances'
  | 'Debit'
  | 'Credit'
  | 'GST'
  | 'TDS'
  | 'Freight'
  | 'Advance'
  | 'Outstanding';

export interface Step27MetricSummaryRow {
  metric: Step27MetricKey;
  domainLabel: string;
  foxproTotal: number;
  erpTotal: number;
  variance: number;
  recordsChecked: number;
  mismatchCount: number;
  status: 'MATCHED' | 'MISMATCH_FOUND' | 'NO_RECORDS';
  formulaPreserved: boolean;
  notes: string;
}

export interface CalculationMismatchReportModel {
  generatedAtIso: string;
  existingFormulasPreserved: boolean;
  formulasModified: number;
  recordsModified: number;
  savedToDatabase: boolean;
  totalSourceRecordsChecked: number;
  totalLiveErpRecordsChecked: number;
  totalMismatchesFound: number;
  totalCriticalMismatches: number;
  totalWarningMismatches: number;
  metricBreakdown: Step27MetricSummaryRow[];
  formulaComparisons: FormulaComparisonSpec[];
  categorySummaries: CalculationCategoryAuditSummary[];
  mismatches: CalculationMismatchEvidenceEntry[];
  mismatchesTruncated: boolean;
  liveErpTotals: {
    cnFreightTotal: number;
    billGrossTotal: number;
    gstTotal: number;
    tdsTotal: number;
    advancesTotal: number;
    paymentsTotal: number;
    outstandingTotal: number;
    voucherDebitTotal: number;
    voucherCreditTotal: number;
  };
  auditNote: string;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normDocKey(s: string | undefined): string {
  return String(s || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Pure read-only FoxPro vs ERP Calculation Comparison & Mismatch Report builder (STEP 27).
 * Covers Totals, Balances, Debit, Credit, GST, TDS, Freight, Advance, and Outstanding amounts.
 * Never modifies existing ERP formulas or records.
 */
export function buildCalculationMismatchReportModel(params: {
  scanResult: AutoCollectedOldDataResult;
  liveErp: {
    parties: Party[];
    consignments: ConsignmentNote[];
    invoices: Invoice[];
    lorryHires: LorryHire[];
    transactions: TransactionRecord[];
  };
}): CalculationMismatchReportModel {
  const { scanResult, liveErp } = params;
  const baseAudit = scanResult.calculationAuditReport;

  const extraMismatches: CalculationMismatchEvidenceEntry[] = [];

  // Cross-check live ERP vs matched FoxPro parsed invoices for Outstanding & Advance amounts
  const liveInvMap = new Map<string, Invoice>();
  for (const inv of liveErp.invoices || []) {
    const k = normDocKey(inv.invoiceNo);
    if (k && !liveInvMap.has(k)) liveInvMap.set(k, inv);
  }

  for (const fpInv of scanResult.invoices || []) {
    const k = normDocKey(fpInv.invoiceNo);
    const live = liveInvMap.get(k);
    if (!live) continue;

    const fpAdv = round2(fpInv.advanceReceived || 0);
    const liveAdv = round2(live.advanceReceived || 0);
    if (Math.abs(fpAdv - liveAdv) > 1) {
      extraMismatches.push({
        category: 'Advances',
        severity: 'warning',
        mismatchKind: 'Existing ERP Invoice Advance vs FoxPro Advance',
        sourceTable: 'FoxPro Invoice vs Live ERP',
        dbfRowNo: 0,
        docNo: fpInv.invoiceNo,
        docDateIso: fpInv.invoiceDate || '',
        partyOrLedger: fpInv.partyName || live.partyName || 'Unknown Party',
        foxproFormulaOrSource: `FoxPro Invoice advanceReceived (${fpAdv})`,
        foxproValue: fpAdv,
        erpFormulaOrTarget: `Live ERP Invoice (${live.invoiceNo}) advanceReceived (${liveAdv})`,
        erpValue: liveAdv,
        variance: round2(fpAdv - liveAdv),
        evidence: `Live ERP Invoice ${live.invoiceNo} stores advance ₹${liveAdv} while FoxPro source row carries ₹${fpAdv}.`,
      });
    }

    const fpOutstanding = round2(
      Math.max(0, (fpInv.grandTotal || 0) - (fpInv.paidAmount || 0) - (fpInv.tdsAmount || 0))
    );
    const liveOutstanding = round2(
      Math.max(0, (live.grandTotal || 0) - (live.paidAmount || 0) - (live.tdsAmount || 0))
    );
    if (Math.abs(fpOutstanding - liveOutstanding) > 1) {
      extraMismatches.push({
        category: 'Balances',
        severity: Math.abs(fpOutstanding - liveOutstanding) > 100 ? 'critical' : 'warning',
        mismatchKind: 'Existing ERP Invoice Outstanding vs FoxPro Outstanding Due',
        sourceTable: 'FoxPro Invoice vs Live ERP',
        dbfRowNo: 0,
        docNo: fpInv.invoiceNo,
        docDateIso: fpInv.invoiceDate || '',
        partyOrLedger: fpInv.partyName || live.partyName || 'Unknown Party',
        foxproFormulaOrSource: `FoxPro Net Outstanding (${fpOutstanding})`,
        foxproValue: fpOutstanding,
        erpFormulaOrTarget: `Live ERP Outstanding = GrandTotal - Paid - TDS (${liveOutstanding})`,
        erpValue: liveOutstanding,
        variance: round2(fpOutstanding - liveOutstanding),
        evidence: `Live ERP Invoice ${live.invoiceNo} outstanding balance is ₹${liveOutstanding} vs FoxPro-derived ₹${fpOutstanding}.`,
      });
    }
  }

  // Cross-check live ERP vs matched FoxPro lorry hires for Advance Paid
  const liveLhMap = new Map<string, LorryHire>();
  for (const lh of liveErp.lorryHires || []) {
    const k = normDocKey(lh.cnNo);
    if (k && !liveLhMap.has(k)) liveLhMap.set(k, lh);
  }

  for (const fpLh of scanResult.lorryHires || []) {
    const k = normDocKey(fpLh.cnNo);
    const live = liveLhMap.get(k);
    if (!live) continue;

    const fpAdv = round2((fpLh.advancePaid || 0) + (fpLh.extraAdvanceAmt || 0));
    const liveAdv = round2((live.advancePaid || 0) + (live.extraAdvanceAmt || 0));
    if (Math.abs(fpAdv - liveAdv) > 1) {
      extraMismatches.push({
        category: 'Advances',
        severity: 'warning',
        mismatchKind: 'Existing ERP Lorry Advance vs FoxPro Lorry Advance',
        sourceTable: 'FoxPro LorryHire vs Live ERP',
        dbfRowNo: 0,
        docNo: fpLh.cnNo,
        docDateIso: fpLh.cnDate || '',
        partyOrLedger: fpLh.ownerName || fpLh.brokerName || 'Unknown Owner',
        foxproFormulaOrSource: `FoxPro Lorry Advance + Extra (${fpAdv})`,
        foxproValue: fpAdv,
        erpFormulaOrTarget: `Live ERP LorryHire (${live.cnNo}) advancePaid + extraAdvanceAmt (${liveAdv})`,
        erpValue: liveAdv,
        variance: round2(fpAdv - liveAdv),
        evidence: `Live ERP LorryHire ${live.cnNo} stores advance ₹${liveAdv} while FoxPro source carries ₹${fpAdv}.`,
      });
    }
  }

  // Live ERP aggregate rollup (read-only snapshot)
  const finalizedInvoices = (liveErp.invoices || []).filter((inv) => inv.finalized !== false);
  const liveCnFreightTotal = round2(
    (liveErp.consignments || []).reduce((s, c) => s + (c.totalFreight || 0), 0)
  );
  const liveBillGrossTotal = round2(
    finalizedInvoices.reduce(
      (s, inv) => s + (inv.docKind === 'Credit Note' ? -(inv.grandTotal || 0) : inv.grandTotal || 0),
      0
    )
  );
  const liveGstTotal = round2(
    finalizedInvoices.reduce(
      (s, inv) => s + (inv.docKind === 'Credit Note' ? -(inv.totalTax || 0) : inv.totalTax || 0),
      0
    )
  );
  const liveTdsTotal = round2(
    finalizedInvoices.reduce((s, inv) => s + (inv.tdsAmount || 0), 0) +
      (liveErp.lorryHires || []).reduce((s, lh) => s + (lh.tdsAmount || lh.payTdsAmt || 0), 0)
  );
  const liveAdvancesTotal = round2(
    finalizedInvoices.reduce((s, inv) => s + (inv.advanceReceived || 0), 0) +
      (liveErp.lorryHires || []).reduce(
        (s, lh) => s + (lh.advancePaid || 0) + (lh.extraAdvanceAmt || 0),
        0
      )
  );
  const livePaymentsTotal = round2(
    finalizedInvoices.reduce((s, inv) => s + (inv.paidAmount || 0), 0) +
      (liveErp.lorryHires || []).reduce((s, lh) => s + (lh.balancePaidAmt || 0), 0)
  );
  const liveInvReceivable = Math.max(
    0,
    round2(
      finalizedInvoices.reduce((s, inv) => {
        if (inv.docKind === 'Credit Note') return s - (inv.grandTotal || 0);
        if (inv.status === 'Paid') return s;
        return s + Math.max(0, (inv.grandTotal || 0) - (inv.paidAmount || 0) - (inv.tdsAmount || 0));
      }, 0)
    )
  );
  const liveOutstandingTotal = round2(
    liveInvReceivable +
      (liveErp.lorryHires || []).reduce((s, lh) => s + Math.max(0, lh.balancePayable || 0), 0)
  );
  const liveVoucherDebitTotal = round2(
    (liveErp.transactions || [])
      .filter(
        (t) =>
          t.txType === 'Expense' &&
          String((t.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') !== 'Contra'
      )
      .reduce((s, t) => s + (t.amount || 0), 0)
  );
  const liveVoucherCreditTotal = round2(
    (liveErp.transactions || [])
      .filter(
        (t) =>
          t.txType === 'Income' &&
          String((t.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') !== 'Contra'
      )
      .reduce((s, t) => s + (t.amount || 0), 0)
  );

  const combinedMismatches: CalculationMismatchEvidenceEntry[] = [
    ...(baseAudit?.mismatches || []),
    ...extraMismatches,
  ];

  const totalCriticalMismatches = combinedMismatches.filter((m) => m.severity === 'critical').length;
  const totalWarningMismatches = combinedMismatches.filter((m) => m.severity === 'warning').length;
  const totalMismatchesFound = Math.max(
    (baseAudit?.totalMismatchesFound || 0) + extraMismatches.length,
    combinedMismatches.length
  );

  const countByCat = (cat: CalculationAuditCategory) => {
    const baseSt = baseAudit?.categorySummaries.find((c) => c.category === cat);
    const extraCount = extraMismatches.filter((m) => m.category === cat).length;
    return {
      recordsChecked: baseSt?.recordsChecked || 0,
      mismatchesFound: (baseSt?.mismatchesFound || 0) + extraCount,
      foxproTotalAmount: baseSt?.foxproTotalAmount || 0,
      erpTotalAmount: baseSt?.erpTotalAmount || 0,
      netVariance: round2((baseSt?.foxproTotalAmount || 0) - (baseSt?.erpTotalAmount || 0)),
    };
  };

  const totalsSummary = baseAudit?.sourceVsErpTotalsSummary;
  const catFreight = countByCat('Freight');
  const catGst = countByCat('GST');
  const catTds = countByCat('TDS');
  const catAdv = countByCat('Advances');
  const catBal = countByCat('Balances');
  const catDrCr = countByCat('Debit-Credit');
  const catTot = countByCat('Totals');

  const fpDebit = round2(totalsSummary?.foxproDebitTotal || 0);
  const fpCredit = round2(totalsSummary?.foxproCreditTotal || 0);
  const drCrBalancedDiff = round2(fpDebit - fpCredit);

  const metricBreakdown: Step27MetricSummaryRow[] = [
    {
      metric: 'Totals',
      domainLabel: 'Bill & Document Gross Totals',
      foxproTotal: totalsSummary?.foxproBillGrossTotal || 0,
      erpTotal: totalsSummary?.erpBillGrossTotal || 0,
      variance: round2((totalsSummary?.foxproBillGrossTotal || 0) - (totalsSummary?.erpBillGrossTotal || 0)),
      recordsChecked: catTot.recordsChecked,
      mismatchCount: catTot.mismatchesFound,
      status:
        catTot.recordsChecked === 0
          ? 'NO_RECORDS'
          : catTot.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Compares FoxPro BILLAMT/NETAMT against ERP Taxable + GST + RoundOff (excluding RCM tax).',
    },
    {
      metric: 'Balances',
      domainLabel: 'Party, Bill & Lorry Balances',
      foxproTotal: catBal.foxproTotalAmount,
      erpTotal: catBal.erpTotalAmount,
      variance: catBal.netVariance,
      recordsChecked: catBal.recordsChecked,
      mismatchCount: catBal.mismatchesFound,
      status:
        catBal.recordsChecked === 0
          ? 'NO_RECORDS'
          : catBal.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Verifies CN ToPay vs Freight-Paid, Invoice Paid+TDS <= GrandTotal, and Lorry Net Payable.',
    },
    {
      metric: 'Debit',
      domainLabel: 'Voucher & Ledger Debit Totals',
      foxproTotal: fpDebit,
      erpTotal: fpCredit,
      variance: drCrBalancedDiff,
      recordsChecked: catDrCr.recordsChecked,
      mismatchCount: catDrCr.mismatchesFound,
      status:
        catDrCr.recordsChecked === 0
          ? 'NO_RECORDS'
          : catDrCr.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: `FoxPro Voucher Debits ₹${fpDebit.toFixed(2)} vs Double-Entry Credit offset ₹${fpCredit.toFixed(2)} (Live ERP Expenses: ₹${liveVoucherDebitTotal.toFixed(2)}).`,
    },
    {
      metric: 'Credit',
      domainLabel: 'Voucher & Ledger Credit Totals',
      foxproTotal: fpCredit,
      erpTotal: fpDebit,
      variance: round2(fpCredit - fpDebit),
      recordsChecked: catDrCr.recordsChecked,
      mismatchCount: catDrCr.mismatchesFound,
      status:
        catDrCr.recordsChecked === 0
          ? 'NO_RECORDS'
          : catDrCr.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: `FoxPro Voucher Credits ₹${fpCredit.toFixed(2)} vs Double-Entry Debit offset ₹${fpDebit.toFixed(2)} (Live ERP Receipts: ₹${liveVoucherCreditTotal.toFixed(2)}).`,
    },
    {
      metric: 'GST',
      domainLabel: 'CGST / SGST / IGST & GTA RCM',
      foxproTotal: totalsSummary?.foxproGstTotal || 0,
      erpTotal: totalsSummary?.erpGstTotal || 0,
      variance: round2((totalsSummary?.foxproGstTotal || 0) - (totalsSummary?.erpGstTotal || 0)),
      recordsChecked: catGst.recordsChecked,
      mismatchCount: catGst.mismatchesFound,
      status:
        catGst.recordsChecked === 0
          ? 'NO_RECORDS'
          : catGst.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Checks CGST+SGST+IGST sums, Taxable × Rate%, intrastate split, and RCM Gross-total handling.',
    },
    {
      metric: 'TDS',
      domainLabel: 'Sec 194C TDS (Billing & Lorry Hire)',
      foxproTotal: totalsSummary?.foxproTdsTotal || 0,
      erpTotal: totalsSummary?.erpTdsTotal || 0,
      variance: round2((totalsSummary?.foxproTdsTotal || 0) - (totalsSummary?.erpTdsTotal || 0)),
      recordsChecked: catTds.recordsChecked,
      mismatchCount: catTds.mismatchesFound,
      status:
        catTds.recordsChecked === 0
          ? 'NO_RECORDS'
          : catTds.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Compares FoxPro TDSAMT against ERP Taxable Subtotal × TDS% (detects Gross-incl-GST TDS basis).',
    },
    {
      metric: 'Freight',
      domainLabel: 'CN / LR Freight & Ancillary',
      foxproTotal: totalsSummary?.foxproCnFreightTotal || 0,
      erpTotal: totalsSummary?.erpCnFreightTotal || 0,
      variance: round2((totalsSummary?.foxproCnFreightTotal || 0) - (totalsSummary?.erpCnFreightTotal || 0)),
      recordsChecked: catFreight.recordsChecked,
      mismatchCount: catFreight.mismatchesFound,
      status:
        catFreight.recordsChecked === 0
          ? 'NO_RECORDS'
          : catFreight.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Checks Weight × Rate + Loading/Unloading/Detention/STT vs FoxPro TOTFRT and live ERP CNs.',
    },
    {
      metric: 'Advance',
      domainLabel: 'Challan & Invoice Advances',
      foxproTotal: totalsSummary?.foxproAdvancesTotal || 0,
      erpTotal: totalsSummary?.erpAdvancesTotal || 0,
      variance: round2((totalsSummary?.foxproAdvancesTotal || 0) - (totalsSummary?.erpAdvancesTotal || 0)),
      recordsChecked: catAdv.recordsChecked,
      mismatchCount: catAdv.mismatchesFound,
      status:
        catAdv.recordsChecked === 0
          ? 'NO_RECORDS'
          : catAdv.mismatchesFound > 0
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Checks scalar ADVAMT vs Owner/Broker/Driver/MultiAdv sums and over-advance ceilings.',
    },
    {
      metric: 'Outstanding',
      domainLabel: 'Outstanding Receivable & Payable Dues',
      foxproTotal: totalsSummary?.foxproOutstandingBalanceTotal || 0,
      erpTotal: totalsSummary?.erpOutstandingBalanceTotal || 0,
      variance: round2(
        (totalsSummary?.foxproOutstandingBalanceTotal || 0) -
          (totalsSummary?.erpOutstandingBalanceTotal || 0)
      ),
      recordsChecked: catBal.recordsChecked,
      mismatchCount: combinedMismatches.filter(
        (m) =>
          m.category === 'Balances' &&
          /outstanding|baldue|balamt|due|payable|tds deduction/i.test(`${m.mismatchKind} ${m.evidence}`)
      ).length,
      status:
        catBal.recordsChecked === 0
          ? 'NO_RECORDS'
          : Math.abs(
              (totalsSummary?.foxproOutstandingBalanceTotal || 0) -
                (totalsSummary?.erpOutstandingBalanceTotal || 0)
            ) > 1 ||
            combinedMismatches.some(
              (m) =>
                m.category === 'Balances' &&
                /outstanding|baldue|balamt|due|payable/i.test(m.mismatchKind)
            )
          ? 'MISMATCH_FOUND'
          : 'MATCHED',
      formulaPreserved: true,
      notes: 'Compares stored FoxPro BALDUE/OUTST/BALAMT against ERP Net Receivable / Net Payable dues.',
    },
  ];

  const categorySummaries: CalculationCategoryAuditSummary[] = (
    baseAudit?.categorySummaries || []
  ).map((cs) => {
    const extraForCat = extraMismatches.filter((m) => m.category === cs.category);
    if (extraForCat.length === 0) return cs;
    return {
      ...cs,
      mismatchesFound: cs.mismatchesFound + extraForCat.length,
      criticalCount:
        cs.criticalCount + extraForCat.filter((m) => m.severity === 'critical').length,
      warningCount:
        cs.warningCount + extraForCat.filter((m) => m.severity === 'warning').length,
    };
  });

  const totalLiveErpRecordsChecked =
    (liveErp.parties?.length || 0) +
    (liveErp.consignments?.length || 0) +
    (liveErp.invoices?.length || 0) +
    (liveErp.lorryHires?.length || 0) +
    (liveErp.transactions?.length || 0);

  return {
    generatedAtIso: new Date().toISOString(),
    existingFormulasPreserved: true,
    formulasModified: 0,
    recordsModified: 0,
    savedToDatabase: false,
    totalSourceRecordsChecked: baseAudit?.totalSourceRecordsChecked || 0,
    totalLiveErpRecordsChecked,
    totalMismatchesFound,
    totalCriticalMismatches,
    totalWarningMismatches,
    metricBreakdown,
    formulaComparisons: baseAudit?.formulaComparisons || [],
    categorySummaries,
    mismatches: combinedMismatches,
    mismatchesTruncated: Boolean(baseAudit?.mismatchesTruncated),
    liveErpTotals: {
      cnFreightTotal: liveCnFreightTotal,
      billGrossTotal: liveBillGrossTotal,
      gstTotal: liveGstTotal,
      tdsTotal: liveTdsTotal,
      advancesTotal: liveAdvancesTotal,
      paymentsTotal: livePaymentsTotal,
      outstandingTotal: liveOutstandingTotal,
      voucherDebitTotal: liveVoucherDebitTotal,
      voucherCreditTotal: liveVoucherCreditTotal,
    },
    auditNote:
      'Read-only FoxPro vs ERP calculation audit (STEP 27). Covers Totals, Balances, Debit, Credit, GST, TDS, Freight, Advance, and Outstanding amounts. Zero ERP formulas or database records modified.',
  };
}

export function buildCalculationMismatchReportCsv(model: CalculationMismatchReportModel): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines: string[] = [
    'Section,CategoryOrMetric,SeverityOrStatus,SourceTable,RowNo,DocNo,DocDate,PartyOrLedger,FoxProFormulaOrValue,ErpFormulaOrValue,Variance,EvidenceOrNotes',
  ];

  for (const mb of model.metricBreakdown) {
    lines.push(
      [
        'METRIC_SUMMARY',
        mb.metric,
        mb.status,
        'ALL_SCANNED',
        mb.recordsChecked,
        mb.domainLabel,
        '',
        '',
        mb.foxproTotal.toFixed(2),
        mb.erpTotal.toFixed(2),
        mb.variance.toFixed(2),
        mb.notes,
      ]
        .map(esc)
        .join(',')
    );
  }

  for (const mm of model.mismatches) {
    lines.push(
      [
        'MISMATCH_EVIDENCE',
        mm.category,
        mm.severity.toUpperCase(),
        mm.sourceTable,
        mm.dbfRowNo,
        mm.docNo,
        mm.docDateIso,
        mm.partyOrLedger,
        `${mm.foxproFormulaOrSource} = ${mm.foxproValue.toFixed(2)}`,
        `${mm.erpFormulaOrTarget} = ${mm.erpValue.toFixed(2)}`,
        mm.variance.toFixed(2),
        mm.evidence,
      ]
        .map(esc)
        .join(',')
    );
  }

  return lines.join('\r\n');
}

export function buildCalculationMismatchReportText(model: CalculationMismatchReportModel): string {
  const lines: string[] = [];
  lines.push('====================================================================');
  lines.push('FOXPRO VS ERP CALCULATION MISMATCH REPORT (STEP 27 — READ-ONLY)');
  lines.push('====================================================================');
  lines.push(`Generated At             : ${model.generatedAtIso}`);
  lines.push(`Existing Formulas Kept   : ${model.existingFormulasPreserved ? 'YES (100% Untouched)' : 'NO'}`);
  lines.push(`Formulas Modified        : ${model.formulasModified}`);
  lines.push(`Records Modified         : ${model.recordsModified}`);
  lines.push(`Saved To Database        : ${model.savedToDatabase ? 'YES' : 'NO'}`);
  lines.push(`Source Records Checked   : ${model.totalSourceRecordsChecked}`);
  lines.push(`Live ERP Records Checked : ${model.totalLiveErpRecordsChecked}`);
  lines.push(
    `Total Mismatches         : ${model.totalMismatchesFound} (Critical: ${model.totalCriticalMismatches}, Warning: ${model.totalWarningMismatches})`
  );
  lines.push('');
  lines.push('--- 1. METRIC COMPARISON (TOTALS, BALANCES, DEBIT, CREDIT, GST, TDS, FREIGHT, ADVANCE, OUTSTANDING) ---');
  for (const mb of model.metricBreakdown) {
    lines.push(
      `• [${mb.status}] ${mb.metric} (${mb.domainLabel}) | Checked=${mb.recordsChecked} | FoxPro=${mb.foxproTotal.toFixed(2)} | ERP=${mb.erpTotal.toFixed(2)} | Diff=${mb.variance.toFixed(2)} | Mismatches=${mb.mismatchCount}`
    );
  }
  lines.push('');
  lines.push(`--- 2. DETAILED MISMATCH EVIDENCE (${model.mismatches.length}) ---`);
  if (model.mismatches.length === 0) {
    lines.push('• 0 calculation mismatches detected across scanned FoxPro and ERP records.');
  } else {
    for (const mm of model.mismatches) {
      lines.push(
        `• [${mm.severity.toUpperCase()} · ${mm.category}] ${mm.mismatchKind} | ${mm.sourceTable} Row ${mm.dbfRowNo} (${mm.docNo}) | FoxPro=${mm.foxproValue.toFixed(2)} vs ERP=${mm.erpValue.toFixed(2)} (Diff=${mm.variance.toFixed(2)}) — ${mm.evidence}`
      );
    }
  }
  return lines.join('\n');
}
