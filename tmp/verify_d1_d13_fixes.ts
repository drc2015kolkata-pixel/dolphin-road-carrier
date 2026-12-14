import { autoCollectOldDataFiles } from '../src/lib/foxproDbfImport';
import { extractPaymentMetadata } from '../src/lib/paymentNarration';
import { isIndividualHumanDriverName } from '../src/lib/partySeparation';

type FieldSpec = { name: string; type: 'C' | 'N' | 'D' | 'M'; length: number; decimalCount?: number };

function encodeFixedStr(val: string, len: number): Uint8Array {
  const out = new Uint8Array(len);
  out.fill(0x20);
  const src = String(val ?? '');
  for (let i = 0; i < Math.min(len, src.length); i += 1) {
    out[i] = src.charCodeAt(i) & 0xff;
  }
  return out;
}

function encodeFixedNum(val: number, len: number, dec = 0): Uint8Array {
  const txt = dec > 0 ? Number(val || 0).toFixed(dec) : String(Math.round(Number(val || 0)));
  const out = new Uint8Array(len);
  out.fill(0x20);
  const s = txt.slice(-len);
  const start = len - s.length;
  for (let i = 0; i < s.length; i += 1) {
    out[start + i] = s.charCodeAt(i) & 0xff;
  }
  return out;
}

function buildDbfWithFpt(
  fields: FieldSpec[],
  rows: Array<Record<string, string | number>>
): { dbf: ArrayBuffer; fpt: ArrayBuffer } {
  const blockSize = 512;
  const fptBlocks: Array<{ blockIdx: number; data: Uint8Array }> = [];
  let nextBlock = 1;

  for (const row of rows) {
    for (const f of fields) {
      if (f.type !== 'M') continue;
      const txt = String(row[`__memo_${f.name}`] ?? '');
      if (!txt) {
        row[f.name] = 0;
        continue;
      }
      const enc = new TextEncoder().encode(txt);
      const totalBytes = 8 + enc.length;
      const blocksNeeded = Math.max(1, Math.ceil(totalBytes / blockSize));
      const buf = new Uint8Array(blocksNeeded * blockSize);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, 1, false); // text memo
      dv.setUint32(4, enc.length, false);
      buf.set(enc, 8);
      fptBlocks.push({ blockIdx: nextBlock, data: buf });
      row[f.name] = nextBlock;
      nextBlock += blocksNeeded;
    }
  }

  const fptTotal = new Uint8Array(nextBlock * blockSize);
  const fptHdr = new DataView(fptTotal.buffer);
  fptHdr.setUint32(0, nextBlock, false);
  fptHdr.setUint16(6, blockSize, false);
  for (const b of fptBlocks) {
    fptTotal.set(b.data, b.blockIdx * blockSize);
  }

  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((s, f) => s + f.length, 0);
  const dbf = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const dv = new DataView(dbf.buffer);
  dv.setUint8(0, 0x30); // Visual FoxPro
  dv.setUint8(1, 26);
  dv.setUint8(2, 4);
  dv.setUint8(3, 15);
  dv.setUint32(4, rows.length, true);
  dv.setUint16(8, headerLength, true);
  dv.setUint16(10, recordLength, true);

  let off = 32;
  for (const f of fields) {
    const nameBytes = new TextEncoder().encode(f.name.slice(0, 11));
    dbf.set(nameBytes, off);
    dbf[off + 11] = f.type.charCodeAt(0);
    dbf[off + 16] = f.length;
    dbf[off + 17] = f.decimalCount || 0;
    off += 32;
  }
  dbf[off] = 0x0d;

  for (let r = 0; r < rows.length; r += 1) {
    const recStart = headerLength + r * recordLength;
    dbf[recStart] = 0x20; // active
    let fPos = recStart + 1;
    const row = rows[r];
    for (const f of fields) {
      if (f.type === 'M') {
        const ptr = Number(row[f.name] || 0);
        const mDv = new DataView(dbf.buffer, fPos, 4);
        mDv.setUint32(0, ptr, true);
      } else if (f.type === 'N') {
        dbf.set(encodeFixedNum(Number(row[f.name] || 0), f.length, f.decimalCount || 0), fPos);
      } else if (f.type === 'D') {
        const dStr = String(row[f.name] || '').replace(/-/g, '').slice(0, 8);
        dbf.set(encodeFixedStr(dStr, f.length), fPos);
      } else {
        dbf.set(encodeFixedStr(String(row[f.name] || ''), f.length), fPos);
      }
      fPos += f.length;
    }
  }
  dbf[dbf.length - 1] = 0x1a;

  return { dbf: dbf.buffer, fpt: fptTotal.buffer };
}

function buildDbfWithDbt(
  fields: FieldSpec[],
  rows: Array<Record<string, string | number>>
): { dbf: ArrayBuffer; dbt: ArrayBuffer } {
  const blockSize = 512;
  const dbtChunks: Array<{ blockIdx: number; data: Uint8Array }> = [];
  let nextBlock = 1;

  for (const row of rows) {
    for (const f of fields) {
      if (f.type !== 'M') continue;
      const txt = String(row[`__memo_${f.name}`] ?? '');
      if (!txt) {
        row[f.name] = '';
        continue;
      }
      const enc = new TextEncoder().encode(txt);
      const blocksNeeded = Math.max(1, Math.ceil((enc.length + 2) / blockSize));
      const buf = new Uint8Array(blocksNeeded * blockSize);
      buf.set(enc, 0);
      buf[enc.length] = 0x1a;
      buf[enc.length + 1] = 0x1a;
      dbtChunks.push({ blockIdx: nextBlock, data: buf });
      row[f.name] = String(nextBlock).padStart(10, ' ');
      nextBlock += blocksNeeded;
    }
  }

  const dbtTotal = new Uint8Array(nextBlock * blockSize);
  const dbtHdr = new DataView(dbtTotal.buffer);
  dbtHdr.setUint32(0, nextBlock, true);
  dbtHdr.setUint16(20, blockSize, true);
  for (const c of dbtChunks) {
    dbtTotal.set(c.data, c.blockIdx * blockSize);
  }

  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((s, f) => s + f.length, 0);
  const dbf = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const dv = new DataView(dbf.buffer);
  dv.setUint8(0, 0x83); // dBase III with DBT
  dv.setUint8(1, 26);
  dv.setUint8(2, 4);
  dv.setUint8(3, 18);
  dv.setUint32(4, rows.length, true);
  dv.setUint16(8, headerLength, true);
  dv.setUint16(10, recordLength, true);

  let off = 32;
  for (const f of fields) {
    const nameBytes = new TextEncoder().encode(f.name.slice(0, 11));
    dbf.set(nameBytes, off);
    dbf[off + 11] = f.type.charCodeAt(0);
    dbf[off + 16] = f.length;
    dbf[off + 17] = f.decimalCount || 0;
    off += 32;
  }
  dbf[off] = 0x0d;

  for (let r = 0; r < rows.length; r += 1) {
    const recStart = headerLength + r * recordLength;
    dbf[recStart] = 0x20;
    let fPos = recStart + 1;
    const row = rows[r];
    for (const f of fields) {
      if (f.type === 'M') {
        dbf.set(encodeFixedStr(String(row[f.name] || ''), f.length), fPos);
      } else if (f.type === 'N') {
        dbf.set(encodeFixedNum(Number(row[f.name] || 0), f.length, f.decimalCount || 0), fPos);
      } else if (f.type === 'D') {
        const dStr = String(row[f.name] || '').replace(/-/g, '').slice(0, 8);
        dbf.set(encodeFixedStr(dStr, f.length), fPos);
      } else {
        dbf.set(encodeFixedStr(String(row[f.name] || ''), f.length), fPos);
      }
      fPos += f.length;
    }
  }
  dbf[dbf.length - 1] = 0x1a;

  return { dbf: dbf.buffer, dbt: dbtTotal.buffer };
}

function makeFakeFile(relPath: string, buf: ArrayBuffer): File {
  const leaf = relPath.split('/').pop() || relPath;
  const f = {
    name: leaf,
    size: buf.byteLength,
    webkitRelativePath: relPath,
    arrayBuffer: async () => buf,
  };
  return f as unknown as File;
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  // 1. Empty upload guard
  const emptyRes = await autoCollectOldDataFiles({
    files: [],
    activeFy: 'FY 2026-27',
    branchCode: 'KOL-HQ',
    staffCode: 'ADMIN',
    bankAccountName: 'PUNJAB NATIONAL BANK',
    existingInvoices: [],
    ownerUid: 'test-owner',
  });
  assert(emptyRes.processedFiles.length === 0, 'Empty upload processedFiles should be 0');
  assert(emptyRes.parties.length === 0 && emptyRes.consignments.length === 0, 'Empty upload outputs should be 0');

  // 2. Unit checks
  const utrMeta = extractPaymentMetadata({ description: 'NEFT Ref UTR99887766 agst BILL-001', referenceNo: '', rawMode: 'NEFT' });
  assert(utrMeta.utrNo === 'UTR99887766', `Expected UTR99887766, got ${utrMeta.utrNo}`);
  assert(utrMeta.paymentMode === 'NEFT', `Expected NEFT mode, got ${utrMeta.paymentMode}`);
  assert(!isIndividualHumanDriverName('INVALID-TRUCK-NAME-123'), 'INVALID-TRUCK-NAME-123 must be rejected as human driver');
  assert(isIndividualHumanDriverName('RAMESH KUMAR YADAV'), 'RAMESH KUMAR YADAV must be accepted');

  // 3. Build rich multi-FY multi-table fixture
  const files: File[] = [];

  // Folder 0001 (FY 2025-26) masters & undated warning check
  const head2526 = buildDbfWithFpt(
    [
      { name: 'HCODE', type: 'C', length: 8 },
      { name: 'HNAME', type: 'C', length: 40 },
      { name: 'GSTNO', type: 'C', length: 15 },
      { name: 'CGST', type: 'N', length: 10, decimalCount: 2 },
      { name: 'ADD1', type: 'C', length: 30 },
      { name: 'CITY', type: 'C', length: 20 },
      { name: 'OPBAL', type: 'N', length: 12, decimalCount: 2 },
      { name: 'OPDC', type: 'C', length: 2 },
    ],
    [
      { HCODE: 'P001', HNAME: 'TATA STEEL BSL LTD', GSTNO: '19AABCU9603R1ZM', CGST: 612.5, ADD1: 'PARK STREET', CITY: 'KOLKATA', OPBAL: 125000, OPDC: 'Dr' },
    ]
  );
  files.push(makeFakeFile('KURVFP/0001/HEAD.DBF', head2526.dbf));

  const comp2526 = buildDbfWithFpt(
    [
      { name: 'COMPNAME', type: 'C', length: 30 },
      { name: 'FROMDT', type: 'D', length: 8 },
      { name: 'TODT', type: 'D', length: 8 },
      { name: 'FINYEAR', type: 'C', length: 10 },
    ],
    [{ COMPNAME: 'DOLPHIN ROAD CARRIER', FROMDT: '2025-04-01', TODT: '2026-03-31', FINYEAR: '2025-26' }]
  );
  files.push(makeFakeFile('KURVFP/0001/COMP.DBF', comp2526.dbf));

  // GROUP, COSTCENT, PLANT
  const grp = buildDbfWithFpt(
    [{ name: 'GCODE', type: 'C', length: 6 }, { name: 'GNAME', type: 'C', length: 30 }],
    [{ GCODE: 'G01', GNAME: 'SUNDRY DEBTORS' }, { GCODE: 'G02', GNAME: 'BANK ACCOUNTS' }, { GCODE: 'G03', GNAME: 'CASH IN HAND' }]
  );
  files.push(makeFakeFile('KURVFP/0001/GROUP.DBF', grp.dbf));

  const cc = buildDbfWithFpt(
    [{ name: 'CCCODE', type: 'C', length: 6 }, { name: 'CCNAME', type: 'C', length: 30 }],
    [{ CCCODE: 'CC1', CCNAME: 'KOLKATA HUB' }]
  );
  files.push(makeFakeFile('KURVFP/0001/COSTCENT.DBF', cc.dbf));

  const pl = buildDbfWithFpt(
    [{ name: 'PLANTCD', type: 'C', length: 6 }, { name: 'PLANTNAME', type: 'C', length: 30 }],
    [{ PLANTCD: 'P01', PLANTNAME: 'HALDIA PLANT' }]
  );
  files.push(makeFakeFile('KURVFP/0001/PLANT.DBF', pl.dbf));

  // LEDGER.DBF with Debtor + Cash + Bank
  const led = buildDbfWithFpt(
    [
      { name: 'LCODE', type: 'C', length: 8 },
      { name: 'LNAME', type: 'C', length: 35 },
      { name: 'GCODE', type: 'C', length: 6 },
      { name: 'OPBAL', type: 'N', length: 12, decimalCount: 2 },
      { name: 'OPDC', type: 'C', length: 2 },
    ],
    [
      { LCODE: 'L001', LNAME: 'CASH IN HAND', GCODE: 'G03', OPBAL: 45000, OPDC: 'Dr' },
      { LCODE: 'L002', LNAME: 'PUNJAB NATIONAL BANK', GCODE: 'G02', OPBAL: 310000, OPDC: 'Dr' },
    ]
  );
  files.push(makeFakeFile('KURVFP/0001/LEDGER.DBF', led.dbf));

  // BROKER.DBF (with company suffix — must stay Broker!)
  const brk = buildDbfWithFpt(
    [
      { name: 'BCODE', type: 'C', length: 8 },
      { name: 'BNAME', type: 'C', length: 35 },
      { name: 'PAN', type: 'C', length: 10 },
      { name: 'OPBAL', type: 'N', length: 12, decimalCount: 2 },
      { name: 'OPDC', type: 'C', length: 2 },
    ],
    [{ BCODE: 'B01', BNAME: 'ABC ROADLINES PVT LTD', PAN: 'AAACA1234B', OPBAL: 18500, OPDC: 'Cr' }]
  );
  files.push(makeFakeFile('KURVFP/0001/BROKER.DBF', brk.dbf));

  // OWNRMAST.DBF (with company suffix — must stay TruckOwner and NOT enter logisticsParties!)
  const own = buildDbfWithFpt(
    [
      { name: 'OCODE', type: 'C', length: 8 },
      { name: 'OWNRNAME', type: 'C', length: 35 },
      { name: 'VHLNO', type: 'C', length: 15 },
      { name: 'PAN', type: 'C', length: 10 },
      { name: 'OPBAL', type: 'N', length: 12, decimalCount: 2 },
      { name: 'OPDC', type: 'C', length: 2 },
    ],
    [{ OCODE: 'O01', OWNRNAME: 'SHREE GANESH LOGISTICS', VHLNO: 'WB11C4321', PAN: 'BBBPG5678K', OPBAL: 42000, OPDC: 'Cr' }]
  );
  files.push(makeFakeFile('KURVFP/0001/OWNRMAST.DBF', own.dbf));

  // DRIVER.DBF (one real human, one invalid placeholder)
  const drv = buildDbfWithFpt(
    [
      { name: 'DRVRNAME', type: 'C', length: 35 },
      { name: 'DLNO', type: 'C', length: 20 },
      { name: 'MOBILE', type: 'C', length: 12 },
    ],
    [
      { DRVRNAME: 'RAMESH KUMAR YADAV', DLNO: 'WB012019001234', MOBILE: '9830011223' },
      { DRVRNAME: 'INVALID-TRUCK-NAME-123', DLNO: 'NA', MOBILE: '9999999999' },
    ]
  );
  files.push(makeFakeFile('KURVFP/0001/DRIVER.DBF', drv.dbf));

  // FY 2025-26 CN + FY 2026-27 folder MISNAMED as "2025_26_backup" containing 2026-05-15 rows (FTL, PTL, LOGISTICS)
  const courtran = buildDbfWithFpt(
    [
      { name: 'CNNO', type: 'C', length: 12 },
      { name: 'CNDATE', type: 'D', length: 8 },
      { name: 'CNORCD', type: 'C', length: 8 },
      { name: 'CGST', type: 'N', length: 10, decimalCount: 2 },
      { name: 'TOTFRT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'VHLNO', type: 'C', length: 15 },
      { name: 'DIVISION', type: 'C', length: 12 },
      { name: 'NOTE', type: 'M', length: 4 },
    ],
    [
      { CNNO: 'KOL-101', CNDATE: '2026-05-15', CNORCD: 'P001', CGST: 612.5, TOTFRT: 55000, VHLNO: 'WB11C4321', DIVISION: 'FTL', __memo_NOTE: 'FPT memo instruction handle fragile coil' },
      { CNNO: 'PTL-201', CNDATE: '2026-05-18', CNORCD: 'P001', CGST: 250.0, TOTFRT: 12000, VHLNO: 'WB11C4321', DIVISION: 'PTL', __memo_NOTE: 'PTL hub delivery memo' },
      { CNNO: 'LOG-301', CNDATE: '2026-06-02', CNORCD: 'P001', CGST: 300.0, TOTFRT: 18000, VHLNO: 'WB11C4321', DIVISION: 'LOGISTICS', __memo_NOTE: 'Logistics division docket' },
    ]
  );
  files.push(makeFakeFile('KURVFP/2025_26_misnamed/COURTRAN.DBF', courtran.dbf));
  files.push(makeFakeFile('KURVFP/2025_26_misnamed/COURTRAN.FPT', courtran.fpt));

  // CHALLAN.DBF with ALL 6 payment tiers + .FPT memo + 1 undated row
  const challan = buildDbfWithFpt(
    [
      { name: 'CNNO', type: 'C', length: 12 },
      { name: 'CHLNDT', type: 'D', length: 8 },
      { name: 'VHLNO', type: 'C', length: 15 },
      { name: 'OWNRNAME', type: 'C', length: 30 },
      { name: 'BNAME', type: 'C', length: 30 },
      { name: 'DRVRNAME', type: 'C', length: 25 },
      { name: 'HIREAMT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'OWNADV', type: 'N', length: 10, decimalCount: 2 },
      { name: 'BRKADV', type: 'N', length: 10, decimalCount: 2 },
      { name: 'DRVADV', type: 'N', length: 10, decimalCount: 2 },
      { name: 'RECCHLNO', type: 'C', length: 12 },
      { name: 'RECCHLDT', type: 'D', length: 8 },
      { name: 'EXTADV', type: 'N', length: 10, decimalCount: 2 },
      { name: 'ADVEXDT', type: 'D', length: 8 },
      { name: 'PAY1AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PAY1DT', type: 'D', length: 8 },
      { name: 'PAY1REF', type: 'C', length: 15 },
      { name: 'PAY1MODE', type: 'C', length: 10 },
      { name: 'PAY2AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PAY3AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PAY4AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PAY5AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PAY6AMT', type: 'N', length: 10, decimalCount: 2 },
      { name: 'TDS', type: 'N', length: 10, decimalCount: 2 },
      { name: 'PARKING', type: 'N', length: 10, decimalCount: 2 },
      { name: 'KATA', type: 'N', length: 10, decimalCount: 2 },
      { name: 'SHORTAGE', type: 'N', length: 10, decimalCount: 2 },
      { name: 'DAMAGE', type: 'N', length: 10, decimalCount: 2 },
      { name: 'BALPAID', type: 'N', length: 10, decimalCount: 2 },
      { name: 'BALPAIDDT', type: 'D', length: 8 },
      { name: 'PAYMODE', type: 'C', length: 10 },
      { name: 'PAYREF', type: 'C', length: 16 },
      { name: 'FY', type: 'C', length: 10 },
      { name: 'REMARK', type: 'M', length: 4 },
    ],
    [
      {
        CNNO: 'KOL-101',
        CHLNDT: '2026-05-15',
        VHLNO: 'WB11C4321',
        OWNRNAME: 'SHREE GANESH LOGISTICS',
        BNAME: 'ABC ROADLINES PVT LTD',
        DRVRNAME: 'RAMESH KUMAR YADAV',
        HIREAMT: 48000,
        OWNADV: 7000,
        BRKADV: 2000,
        DRVADV: 1000,
        RECCHLNO: 'RCH-09',
        RECCHLDT: '2026-05-15',
        EXTADV: 2000,
        ADVEXDT: '2026-05-17',
        PAY1AMT: 3000,
        PAY1DT: '2026-05-19',
        PAY1REF: 'NEFT111',
        PAY1MODE: 'NEFT',
        PAY2AMT: 1000,
        PAY3AMT: 1000,
        PAY4AMT: 1000,
        PAY5AMT: 1000,
        PAY6AMT: 1000,
        TDS: 480,
        PARKING: 500,
        KATA: 200,
        SHORTAGE: 300,
        DAMAGE: 100,
        BALPAID: 8000,
        BALPAIDDT: '2026-05-25',
        PAYMODE: 'RTGS',
        PAYREF: 'UTR77665544',
        FY: '2026-27',
        __memo_REMARK: 'All 6 tiers settled cleanly',
      },
      {
        CNNO: 'KOL-UNDATED',
        CHLNDT: '',
        VHLNO: 'WB11C4321',
        HIREAMT: 15000,
        FY: '2025-26',
        __memo_REMARK: 'Undated FY 2025-26 challan row',
      },
    ]
  );
  files.push(makeFakeFile('KURVFP/0002/CHALLAN.DBF', challan.dbf));
  files.push(makeFakeFile('KURVFP/0002/CHALLAN.FPT', challan.fpt));

  // BILMAST.DBF with CGST=612.5, NO GSTNO on invoice row (should lookup valid GSTIN or stay blank, NEVER 612.5!)
  // Invoice 1: FTL for unregistered customer NO-GST-PARTY with CGST=612.5 -> partyGstin MUST BE ''!
  // Invoice 2: PTL bill -> goes strictly to logisticsInvoices!
  const bilmast = buildDbfWithFpt(
    [
      { name: 'BILLNO', type: 'C', length: 12 },
      { name: 'BILLDATE', type: 'D', length: 8 },
      { name: 'HCODE', type: 'C', length: 8 },
      { name: 'PARTYNAME', type: 'C', length: 35 },
      { name: 'CGST', type: 'N', length: 10, decimalCount: 2 },
      { name: 'SGST', type: 'N', length: 10, decimalCount: 2 },
      { name: 'FREIGHT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'GRANDTOT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'DIVISION', type: 'C', length: 12 },
      { name: 'CRDAYS', type: 'N', length: 4 },
      { name: 'BILLID', type: 'C', length: 8 },
      { name: 'MEMONOTE', type: 'M', length: 4 },
    ],
    [
      {
        BILLNO: 'BILL-001',
        BILLDATE: '2026-05-20',
        HCODE: 'P999',
        PARTYNAME: 'UNREGISTERED FREIGHT CLIENT',
        CGST: 612.5,
        SGST: 612.5,
        FREIGHT: 24500,
        GRANDTOT: 25725,
        DIVISION: 'FTL',
        CRDAYS: 30,
        BILLID: 'B0001',
        __memo_MEMONOTE: 'FTL Tax Invoice memo clause',
      },
      {
        BILLNO: 'PTL-INV-01',
        BILLDATE: '2026-05-22',
        HCODE: 'P001',
        PARTYNAME: 'TATA STEEL BSL LTD',
        CGST: 300,
        SGST: 300,
        FREIGHT: 12000,
        GRANDTOT: 12600,
        DIVISION: 'PTL',
        CRDAYS: 15,
        BILLID: 'B0002',
        __memo_MEMONOTE: 'PTL division invoice memo',
      },
    ]
  );
  files.push(makeFakeFile('KURVFP/0002/BILMAST.DBF', bilmast.dbf));
  files.push(makeFakeFile('KURVFP/0002/BILMAST.FPT', bilmast.fpt));

  // VOUCH.DBF + VOUCH.DBT (dBase III) with UTR99887766 against BILL-001 + Cashbook Voucher + PTL Voucher
  const vouch = buildDbfWithDbt(
    [
      { name: 'VNO', type: 'C', length: 12 },
      { name: 'VDATE', type: 'D', length: 8 },
      { name: 'PARTYNAME', type: 'C', length: 35 },
      { name: 'CRAMT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'DRAMT', type: 'N', length: 12, decimalCount: 2 },
      { name: 'MODE', type: 'C', length: 15 },
      { name: 'BANKNAME', type: 'C', length: 20 },
      { name: 'DIVISION', type: 'C', length: 12 },
      { name: 'NARR', type: 'M', length: 10 },
    ],
    [
      {
        VNO: 'V-001',
        VDATE: '2026-05-28',
        PARTYNAME: 'UNREGISTERED FREIGHT CLIENT',
        CRAMT: 25725,
        DRAMT: 0,
        MODE: 'NEFT',
        BANKNAME: 'PNB JORASANKO',
        DIVISION: 'FTL',
        __memo_NARR: 'NEFT Ref UTR99887766 agst Bill BILL-001',
      },
      {
        VNO: 'V-002',
        VDATE: '2026-05-29',
        PARTYNAME: 'CASH IN HAND',
        CRAMT: 0,
        DRAMT: 1200,
        MODE: 'CASH',
        BANKNAME: '',
        DIVISION: 'FTL',
        __memo_NARR: 'Cash diesel petty voucher',
      },
      {
        VNO: 'V-003',
        VDATE: '2026-05-30',
        PARTYNAME: 'TATA STEEL BSL LTD',
        CRAMT: 12600,
        DRAMT: 0,
        MODE: 'NEFT',
        BANKNAME: 'PNB JORASANKO',
        DIVISION: 'PTL',
        __memo_NARR: 'PTL receipt agst PTL-INV-01 UTR55443322',
      },
    ]
  );
  files.push(makeFakeFile('KURVFP/0002/VOUCH.DBF', vouch.dbf));
  files.push(makeFakeFile('KURVFP/0002/VOUCH.DBT', vouch.dbt));

  const out = await autoCollectOldDataFiles({
    files,
    activeFy: 'FY 2026-27',
    branchCode: 'KOL-HQ',
    staffCode: 'ADMIN',
    bankAccountName: 'PUNJAB NATIONAL BANK',
    existingInvoices: [],
    ownerUid: 'test-owner',
  });

  // Assertions across ALL D1-D13 fixes
  assert(out.detectedFys.includes('FY 2025-26') && out.detectedFys.includes('FY 2026-27'), `detectedFys mismatch: ${out.detectedFys.join(',')}`);
  const misnamedSummary = out.folderSummary.find((f) => f.folder.includes('2025_26_misnamed'));
  assert(misnamedSummary?.fy === 'FY 2026-27', `Misnamed folder FY expected 'FY 2026-27', got ${misnamedSummary?.fy}`);

  // GST field collision check
  const ftlInv = out.invoices.find((i) => i.invoiceNo === 'BILL-001');
  assert(ftlInv && ftlInv.partyGstin === '', `Expected empty partyGstin for UNREGISTERED FREIGHT CLIENT (not CGST 612.5), got "${ftlInv?.partyGstin}"`);
  assert(ftlInv?.dueDate === '2026-06-19', `Expected dueDate 2026-06-19 (+30 crDays), got ${ftlInv?.dueDate}`);
  assert(ftlInv?.remarks?.includes('FTL Tax Invoice memo clause'), 'BILMAST .FPT memo not extracted');
  assert(ftlInv?.status === 'Paid' && ftlInv?.paidAmount === 25725, `Expected BILL-001 settled Paid 25725 via VOUCH.DBT, got status=${ftlInv?.status}, paid=${ftlInv?.paidAmount}`);

  // Cash vs Bank opening balances & non-Debtor exclusion from Parties
  assert(!out.parties.some((p) => /cash in hand|punjab national bank/i.test(p.name)), 'Cash/Bank ledgers must NOT pollute Billing Parties');
  assert(out.fyPartyOpeningBalances['FY 2025-26']?.__CASH__?.amount === 45000, 'Expected __CASH__ opening 45000 in FY 2025-26');
  assert(out.fyPartyOpeningBalances['FY 2025-26']?.['PUNJAB NATIONAL BANK']?.amount === 310000, 'Expected PNB opening 310000 in FY 2025-26');

  // Group, Cost Center, Plant codes
  assert(out.accountGroups.some((g) => g.includes('G01')), 'GROUP code missing');
  assert(out.costCenters.some((c) => c.includes('CC1 KOLKATA HUB')), 'COSTCENT code+name missing');
  assert(out.plantCodes.some((p) => p.includes('P01 HALDIA PLANT')), 'PLANT code+name missing');

  // Role preservation + non-human driver filtering
  const abcBroker = out.parties.find((p) => p.name === 'ABC ROADLINES PVT LTD');
  assert(abcBroker?.partyType === 'Broker', `Expected Broker, got ${abcBroker?.partyType}`);
  const ganeshOwner = out.parties.find((p) => p.name === 'SHREE GANESH LOGISTICS');
  assert(ganeshOwner?.partyType === 'TruckOwner', `Expected TruckOwner, got ${ganeshOwner?.partyType}`);
  assert(!out.logisticsParties.some((lp) => (lp.partyType as string) === 'TruckOwner' || lp.name === 'SHREE GANESH LOGISTICS'), 'TruckOwner leaked into logisticsParties!');
  assert(out.drivers.length === 1 && out.drivers[0].name === 'RAMESH KUMAR YADAV', `Drivers check failed: ${JSON.stringify(out.drivers.map((d) => d.name))}`);

  // 6 Lorry Hire Payment Slots & FPT memo + Undated row FY attribution
  const lh1 = out.lorryHires.find((l) => l.cnNo === 'KOL-101');
  assert(lh1, 'Missing KOL-101 LorryHire');
  assert(lh1!.advancePaid === 10000 && lh1!.advances?.length === 3 && lh1!.hasMultiAdvance === true, 'Multi-payee advance split failed');
  assert(lh1!.extraAdvanceAmt === 2000 && lh1!.advExDate === '2026-05-17', 'Extra advance slot failed');
  assert(lh1!.payInstallments?.length === 6 && lh1!.payInstallments[0].refNo === 'NEFT111', 'PAY1..PAY6 installments failed');
  assert(lh1!.receiptChallanNo === 'RCH-09' && lh1!.tdsAmount === 480 && lh1!.parkingCharge === 500 && lh1!.kataCharge === 200, 'ReceiptChallan/TDS/Parking/Kata failed');
  assert(lh1!.balancePaidAmt === 8000 && lh1!.paymentMode === 'RTGS' && lh1!.paymentRef === 'UTR77665544', 'Balance settlement failed');
  assert(lh1!.balancePayable === 26420, `Expected reconciled balancePayable 26420, got ${lh1!.balancePayable}`);
  assert(lh1!.remarks?.includes('All 6 tiers settled cleanly'), 'CHALLAN .FPT memo failed');

  const lhUndated = out.lorryHires.find((l) => l.cnNo === 'KOL-UNDATED');
  assert(lhUndated && lhUndated.cnDate === '' && lhUndated.financialYear === 'FY 2025-26', `Undated challan check failed: cnDate=${lhUndated?.cnDate}, fy=${lhUndated?.financialYear}`);
  assert(out.warnings.some((w) => w.includes('KOL-UNDATED')), 'Expected warning for undated challan row');

  // VOUCH.DBT + Cash vs Bank ledger separation
  const bankTx = out.transactions.find((t) => t.txCode === 'V-001');
  const cashTx = out.transactions.find((t) => t.txCode === 'V-002');
  assert(bankTx?.utrNo === 'UTR99887766' && bankTx?.linkedInvoiceNo === 'BILL-001', `V-001 DBT UTR/bill match failed: utr=${bankTx?.utrNo}, inv=${bankTx?.linkedInvoiceNo}`);
  assert(bankTx?.ledgerAccount?.startsWith('Bank A/c'), `Expected Bank A/c ledgerAccount, got ${bankTx?.ledgerAccount}`);
  assert(cashTx?.ledgerAccount === 'Cash-in-Hand A/c' && cashTx?.paymentMode === 'Cash', `Expected Cash-in-Hand A/c, got ${cashTx?.ledgerAccount}`);

  // FTL vs PTL/LOGISTICS Division Separation
  assert(out.consignments.length === 1 && out.consignments[0].cnNo === 'KOL-101' && out.consignments[0].division === 'FTL', 'FTL consignments must contain ONLY KOL-101');
  assert(out.consignments[0].remarks?.includes('FPT memo instruction'), 'COURTRAN .FPT memo failed');
  assert(out.logisticsDockets.length === 2, `Expected 2 logistics dockets (PTL-201 & LOG-301), got ${out.logisticsDockets.length}`);
  assert(!out.logisticsDockets.some((d) => d.docketNo === 'KOL-101'), 'FTL CN KOL-101 leaked into logisticsDockets!');
  assert(out.logisticsDockets.some((d) => d.docketNo === 'PTL-201' && d.division === 'PTL'), 'PTL-201 missing');
  assert(out.logisticsDockets.some((d) => d.docketNo === 'LOG-301' && d.division === 'LOGISTICS'), 'LOG-301 missing');

  assert(out.invoices.length === 1 && out.invoices[0].invoiceNo === 'BILL-001', 'FTL invoices must contain ONLY BILL-001');
  assert(out.logisticsInvoices.length === 1 && out.logisticsInvoices[0].docNo === 'PTL-INV-01' && out.logisticsInvoices[0].division === 'PTL', 'logisticsInvoices must contain ONLY PTL-INV-01');
  assert(out.logisticsInvoices[0].status === 'Paid' && out.logisticsInvoices[0].paidAmount === 12600, 'PTL-INV-01 should settle via PTL receipt V-003');
  assert(out.transactions.length === 2 && !out.logisticsLedgers.some((l) => l.voucherNo === 'V-001' || l.voucherNo === 'V-002'), 'FTL vouchers leaked into logisticsLedgers');
  assert(out.logisticsLedgers.length === 1 && out.logisticsLedgers[0].voucherNo === 'V-003' && out.logisticsLedgers[0].utrNo === 'UTR55443322', 'PTL voucher V-003 DBT check failed');

  console.log('ALL_D1_D13_ASSERTIONS_PASSED', JSON.stringify({
    detectedFys: out.detectedFys,
    misnamedFolderResolvedFy: misnamedSummary?.fy,
    ftlInvoices: out.invoices.map((i) => ({ no: i.invoiceNo, gstin: i.partyGstin, due: i.dueDate, paid: i.paidAmount, status: i.status })),
    logisticsInvoices: out.logisticsInvoices.map((i) => ({ no: i.docNo, div: i.division, paid: i.paidAmount, status: i.status })),
    ftlConsignments: out.consignments.map((c) => ({ cn: c.cnNo, div: c.division, remarks: c.remarks })),
    logisticsDockets: out.logisticsDockets.map((d) => ({ dk: d.docketNo, div: d.division })),
    challanKol101: {
      adv: lh1?.advancePaid,
      extAdv: lh1?.extraAdvanceAmt,
      installments: lh1?.payInstallments?.length,
      splits: lh1?.advances?.length,
      balPaid: lh1?.balancePaidAmt,
      balDue: lh1?.balancePayable,
      tds: lh1?.tdsAmount,
    },
    vouchers: out.transactions.map((t) => ({ vno: t.txCode, acct: t.ledgerAccount, utr: t.utrNo, inv: t.linkedInvoiceNo })),
    logisticsLedgers: out.logisticsLedgers.map((l) => ({ vno: l.voucherNo, div: l.division, utr: l.utrNo, doc: l.linkedDocNo })),
    partiesRoles: out.parties.map((p) => ({ name: p.name, type: p.partyType })),
    cashOpening2526: out.fyPartyOpeningBalances['FY 2025-26']?.__CASH__,
    warnings: out.warnings,
    verificationSummary: { active: out.verificationSummary.totalActiveRows, imported: out.verificationSummary.totalImportedRows, missed: out.verificationSummary.missedRows },
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
