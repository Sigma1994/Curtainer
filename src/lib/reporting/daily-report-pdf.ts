import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { ComprehensiveAnalyticsBundle, CoreAnalyticsReport } from './analytics-engine.ts';

type RGB = [number, number, number];

const ESPRESSO: RGB = [22, 20, 18];
const INK: RGB = [28, 25, 23];
const MUTED: RGB = [100, 96, 90];
const BRASS: RGB = [184, 146, 90];
const EMERALD: RGB = [20, 89, 62];
const TEAL: RGB = [13, 148, 136];
const BLUE: RGB = [37, 99, 235];
const INDIGO: RGB = [124, 58, 237];
const AMBER: RGB = [217, 119, 6];
const CRIMSON: RGB = [185, 28, 28];
const PAPER: RGB = [248, 246, 242];
const HAIRLINE: RGB = [226, 219, 208];

interface AutoTableDoc extends jsPDF {
  lastAutoTable?: { finalY: number };
}

function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return EMERALD;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function scoreColor(score: number): RGB {
  if (score >= 85) return EMERALD;
  if (score >= 65) return AMBER;
  return CRIMSON;
}

function drawDonutChart(
  doc: jsPDF,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  slices: Array<{ label: string; value: number; color: RGB }>
) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  if (total <= 0) {
    doc.setFillColor(...HAIRLINE);
    doc.circle(cx, cy, outerR, 'F');
    doc.setFillColor(255, 255, 255);
    doc.circle(cx, cy, innerR, 'F');
    doc.setTextColor(...MUTED);
    doc.setFontSize(7.5);
    doc.text('No Data', cx, cy + 2.5, { align: 'center' });
    return;
  }

  let startAngle = -Math.PI / 2;
  const steps = 48;
  for (const slice of slices) {
    const val = Math.max(0, slice.value);
    if (val <= 0) continue;
    const sweep = (val / total) * Math.PI * 2;
    const segs = Math.max(3, Math.ceil((sweep / (Math.PI * 2)) * steps));
    doc.setFillColor(...slice.color);
    // Approximate wedge with triangle fan segments for universal jsPDF compatibility
    for (let i = 0; i < segs; i++) {
      const a0 = startAngle + (sweep * i) / segs;
      const a1 = startAngle + (sweep * (i + 1)) / segs;
      doc.triangle(
        cx,
        cy,
        cx + Math.cos(a0) * outerR,
        cy + Math.sin(a0) * outerR,
        cx + Math.cos(a1) * outerR,
        cy + Math.sin(a1) * outerR,
        'F'
      );
    }
    startAngle += sweep;
  }

  doc.setFillColor(255, 255, 255);
  doc.circle(cx, cy, innerR, 'F');
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('M-Pesa', cx, cy - 1.5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(...MUTED);
  doc.text('Mix', cx, cy + 6.5, { align: 'center' });
}

function drawQualityMeters(
  doc: jsPDF,
  x: number,
  y: number,
  width: number,
  quality: CoreAnalyticsReport['quality']
): number {
  const items = [
    { name: 'CLARITY', metric: quality.clarity },
    { name: 'PRECISION', metric: quality.precision },
    { name: 'ACCURACY', metric: quality.accuracy },
  ];
  const gap = 10;
  const cardW = (width - gap * 2) / 3;
  items.forEach((item, idx) => {
    const cx = x + idx * (cardW + gap);
    const col = scoreColor(item.metric.score);
    doc.setFillColor(...PAPER);
    doc.setDrawColor(...HAIRLINE);
    doc.roundedRect(cx, y, cardW, 40, 5, 5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(item.name, cx + 8, y + 12);

    doc.setTextColor(...col);
    doc.setFontSize(10);
    doc.text(`${item.metric.score}/100`, cx + cardW - 8, y + 13, { align: 'right' });

    // Progress bar track
    const barW = cardW - 16;
    doc.setFillColor(...HAIRLINE);
    doc.roundedRect(cx + 8, y + 19, barW, 5, 2.5, 2.5, 'F');
    doc.setFillColor(...col);
    doc.roundedRect(cx + 8, y + 19, Math.max(4, (barW * item.metric.score) / 100), 5, 2.5, 2.5, 'F');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(...MUTED);
    doc.text(item.metric.grade, cx + 8, y + 33);
  });
  return y + 48;
}

function drawHorizontalBars(
  doc: jsPDF,
  x: number,
  y: number,
  width: number,
  report: CoreAnalyticsReport
): number {
  const data = report.chartData;
  const maxVal = Math.max(
    1,
    ...data.map((d) => Math.max(d.value, d.secondaryValue ?? 0))
  );
  const labelW = 86;
  const valW = 84;
  const trackW = Math.max(80, width - labelW - valW - 16);
  const rowH = report.chartSecondaryLabel ? 24 : 18;
  const boxH = 26 + data.length * rowH + 6;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...HAIRLINE);
  doc.roundedRect(x, y, width, boxH, 6, 6, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...INK);
  doc.text(report.chartTitle, x + 12, y + 15);

  if (report.chartSecondaryLabel) {
    doc.setFontSize(6.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...MUTED);
    doc.text(`■ ${report.chartPrimaryLabel}   ▪ ${report.chartSecondaryLabel}`, x + width - 12, y + 15, { align: 'right' });
  }

  let ry = y + 28;
  for (const row of data) {
    const col = hexToRgb(row.color);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...INK);
    doc.text(row.label.slice(0, 16), x + 12, ry + 7);

    // Primary track
    doc.setFillColor(...PAPER);
    doc.roundedRect(x + 12 + labelW, ry + 1, trackW, 8, 3, 3, 'F');
    const pw = row.value > 0 ? Math.max(3, (trackW * row.value) / maxVal) : 0;
    if (pw > 0) {
      doc.setFillColor(...col);
      doc.roundedRect(x + 12 + labelW, ry + 1, pw, 8, 3, 3, 'F');
    }

    // Secondary comparison bar when present
    if (report.chartSecondaryLabel && row.secondaryValue !== undefined) {
      doc.setFillColor(235, 233, 228);
      doc.roundedRect(x + 12 + labelW, ry + 11, trackW, 5, 2, 2, 'F');
      const sw = row.secondaryValue > 0 ? Math.max(2, (trackW * row.secondaryValue) / maxVal) : 0;
      if (sw > 0) {
        doc.setFillColor(...BRASS);
        doc.roundedRect(x + 12 + labelW, ry + 11, sw, 5, 2, 2, 'F');
      }
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUTED);
    doc.text(row.formattedValue, x + width - 12, ry + 7, { align: 'right' });

    ry += rowH;
  }

  return y + boxH + 10;
}

export function buildExecutiveDailyReportPdfDoc(bundle: ComprehensiveAnalyticsBundle): AutoTableDoc {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' }) as AutoTableDoc;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentW = pageW - margin * 2;
  const { summary } = bundle;

  // --- PAGE 1: Colorful Executive Cover & Overall Dashboard ---
  doc.setFillColor(...ESPRESSO);
  doc.rect(0, 0, pageW, 148, 'F');
  // Vibrant multi-color accent stripe
  const stripeW = pageW / 5;
  [EMERALD, BLUE, TEAL, INDIGO, BRASS].forEach((rgb, i) => {
    doc.setFillColor(...rgb);
    doc.rect(i * stripeW, 0, stripeW + 1, 6, 'F');
  });

  doc.setTextColor(...BRASS);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('ON-DEMAND ANALYTICS REPORT  ·  MANUAL EXPORT ONLY', margin, 36);

  doc.setTextColor(255, 255, 255);
  doc.setFont('times', 'bold');
  doc.setFontSize(26);
  doc.text(`${summary.shopName}`, margin, 68);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.setTextColor(220, 214, 204);
  doc.text(`Comprehensive Business & Operations Report`, margin, 90);

  doc.setFontSize(8.5);
  doc.setTextColor(186, 178, 166);
  doc.text(
    `Generated: ${summary.eat.displayDate} · ${summary.eat.displayTime}   |   Automated Text Summary: ${bundle.deliveryPolicy.scheduledTimeLabel}`,
    margin,
    114
  );

  // Delivery Mode Notice Badge Strip
  doc.setFillColor(38, 34, 30);
  doc.roundedRect(margin, 124, contentW, 16, 3, 3, 'F');
  doc.setTextColor(214, 194, 158);
  doc.setFontSize(6.8);
  doc.text(
    'Delivery Policy: Daily PDF = On-Demand Only   ·   Full Report = On-Demand Only   ·   Daily Text Summary = Automated Scheduled Broadcast',
    margin + 10,
    134.5
  );

  let y = 166;

  // Overall Quality Scorecard (CLARITY / PRECISION / ACCURACY)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...INK);
  doc.text(`Overall Report Quality Evaluation  (${bundle.overallQuality.overallScore}/100)`, margin, y);
  y += 8;
  y = drawQualityMeters(doc, margin, y, contentW, bundle.overallQuality);

  // Top KPI Strip (4 colorful cards)
  const kpiGap = 8;
  const kpiW = (contentW - kpiGap * 3) / 4;
  const coverKpis: Array<{ label: string; value: string; sub: string; color: RGB }> = [
    { label: 'M-PESA COLLECTED', value: `KES ${Math.round(summary.revenue.completedMpesaKes).toLocaleString()}`, sub: `${summary.revenue.completedTxCount} verified receipts`, color: EMERALD },
    { label: 'OPEN BALANCES', value: `KES ${Math.round(summary.revenue.outstandingBalancesKes).toLocaleString()}`, sub: `${summary.revenue.ordersWithBalanceCount} orders owing`, color: AMBER },
    { label: 'OPEN QUOTES', value: String(summary.pipeline.activeQuotesCount), sub: `${summary.staffSla.activeBreachedCount} overdue SLA`, color: BLUE },
    { label: 'USABLE STOCK', value: `${summary.inventory.totalUnreservedMeters.toLocaleString()}m`, sub: `${summary.inventory.lowStockFabrics.length} low SKU(s)`, color: TEAL },
  ];
  coverKpis.forEach((k, i) => {
    const kx = margin + i * (kpiW + kpiGap);
    doc.setFillColor(...k.color);
    doc.roundedRect(kx, y, kpiW, 56, 6, 6, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text(k.label, kx + 10, y + 15);
    doc.setFontSize(13);
    doc.text(k.value, kx + 10, y + 34);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(235, 240, 238);
    doc.text(k.sub, kx + 10, y + 47);
  });
  y += 72;

  // Visual Summary Row: Donut chart (M-Pesa mix) + Orders vertical bar chart
  const halfW = (contentW - 12) / 2;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...HAIRLINE);
  doc.roundedRect(margin, y, halfW, 138, 6, 6, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...INK);
  doc.text('M-Pesa Mix by Purpose', margin + 12, y + 16);

  const purp = summary.revenue.mpesaByPurpose;
  const donutSlices: Array<{ label: string; value: number; color: RGB }> = [
    { label: 'Deposits', value: purp.deposit.amountKes, color: EMERALD },
    { label: 'Balances', value: purp.balance.amountKes, color: BLUE },
    { label: 'Visit Fees', value: purp.visit_fee.amountKes, color: BRASS },
    { label: 'Wholesale', value: purp.b2b_invoice.amountKes, color: INDIGO },
  ];
  drawDonutChart(doc, margin + 62, y + 76, 40, 22, donutSlices);

  let ly = y + 48;
  for (const s of donutSlices) {
    doc.setFillColor(...s.color);
    doc.roundedRect(margin + 114, ly - 5, 7, 7, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...INK);
    doc.text(s.label, margin + 125, ly + 1);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...MUTED);
    doc.text(`KES ${Math.round(s.value).toLocaleString()}`, margin + halfW - 10, ly + 1, { align: 'right' });
    ly += 19;
  }

  // Right card: Vertical bar chart — Orders by Stage
  const rx = margin + halfW + 12;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...HAIRLINE);
  doc.roundedRect(rx, y, halfW, 138, 6, 6, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...INK);
  doc.text('Orders Pipeline by Stage', rx + 12, y + 16);

  const stageBars = bundle.reports.find((r) => r.id === 'orders_fulfillment')?.chartData ?? [];
  const maxStage = Math.max(1, ...stageBars.map((b) => b.value));
  const chartBaseY = y + 112;
  const maxBarH = 74;
  const slotW = (halfW - 24) / Math.max(1, stageBars.length);
  stageBars.forEach((b, i) => {
    const bx = rx + 12 + i * slotW;
    const bh = b.value > 0 ? Math.max(6, (maxBarH * b.value) / maxStage) : 2;
    doc.setFillColor(...hexToRgb(b.color));
    doc.roundedRect(bx + 4, chartBaseY - bh, slotW - 8, bh, 2, 2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...INK);
    doc.text(String(b.value), bx + slotW / 2, chartBaseY - bh - 3, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.7);
    doc.setTextColor(...MUTED);
    doc.text(b.label.slice(0, 7), bx + slotW / 2, chartBaseY + 10, { align: 'center' });
  });
  y += 154;

  // Overall Top 3 Recommendations
  doc.setFillColor(255, 251, 244);
  doc.setDrawColor(...BRASS);
  doc.roundedRect(margin, y, contentW, 132, 6, 6, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...ESPRESSO);
  doc.text('3 Main Executive Recommendations (Priority Order)', margin + 14, y + 20);

  let recY = y + 38;
  for (const rec of bundle.overallRecommendations) {
    const badgeCol = rec.priority === 'high' ? CRIMSON : rec.priority === 'medium' ? AMBER : EMERALD;
    doc.setFillColor(...badgeCol);
    doc.circle(margin + 20, recY + 2, 7, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text(String(rec.rank), margin + 20, recY + 4.5, { align: 'center' });

    doc.setTextColor(...INK);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(`${rec.area}: ${rec.title}`, margin + 34, recY + 3);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUTED);
    const wrapped = doc.splitTextToSize(rec.actionStep, contentW - 48);
    doc.text(wrapped.slice(0, 2), margin + 34, recY + 14);
    recY += 32;
  }

  // --- DEDICATED PAGES FOR EACH CORE REPORT (2 reports per page or clean page breaks) ---
  for (let i = 0; i < bundle.reports.length; i++) {
    const rep = bundle.reports[i];
    const startNewPage = i % 2 === 0;
    if (startNewPage) {
      doc.addPage();
      y = 36;
    } else {
      y += 18;
      if (y + 340 > pageH - 36) {
        doc.addPage();
        y = 36;
      }
    }

    const accent = hexToRgb(rep.accentColor);
    doc.setFillColor(...accent);
    doc.roundedRect(margin, y, contentW, 42, 6, 6, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(rep.title, margin + 14, y + 19);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(rep.subtitle, margin + 14, y + 32);
    y += 50;

    y = drawQualityMeters(doc, margin, y, contentW, rep.quality);

    // 4 KPIs row
    const rkW = (contentW - kpiGap * 3) / 4;
    rep.kpis.forEach((k, idx) => {
      const kx = margin + idx * (rkW + kpiGap);
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(...HAIRLINE);
      doc.roundedRect(kx, y, rkW, 40, 5, 5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(...MUTED);
      doc.text(k.label.toUpperCase(), kx + 8, y + 12);
      doc.setFontSize(10.5);
      doc.setTextColor(...INK);
      doc.text(k.value, kx + 8, y + 26);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2);
      doc.setTextColor(...MUTED);
      doc.text(k.sublabel, kx + 8, y + 35);
    });
    y += 48;

    y = drawHorizontalBars(doc, margin, y, contentW, rep);

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['#', 'Priority', 'Area', '3 Main Business & Operations Recommendations']],
      body: rep.recommendations.map((rec) => [
        String(rec.rank),
        rec.priority.toUpperCase(),
        rec.area,
        `${rec.title}\nAction: ${rec.actionStep}\nImpact: ${rec.expectedImpact}`,
      ]),
      styles: { fontSize: 7.2, cellPadding: 5, textColor: INK, lineColor: HAIRLINE, lineWidth: 0.4 },
      headStyles: { fillColor: accent, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.2 },
      columnStyles: {
        0: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
        1: { cellWidth: 48, fontStyle: 'bold' },
        2: { cellWidth: 74, fontStyle: 'bold' },
      },
      theme: 'grid',
    });

    y = (doc.lastAutoTable?.finalY ?? y + 80) + 6;
  }

  // Footer on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(
      `${summary.shopName} · On-Demand Daily Analytics PDF (${summary.eat.dateKey})`,
      margin,
      pageH - 18
    );
    doc.text(`Page ${p} of ${totalPages}`, pageW - margin, pageH - 18, { align: 'right' });
  }

  return doc;
}

export function downloadDailyReportPdf(bundle: ComprehensiveAnalyticsBundle): string {
  const doc = buildExecutiveDailyReportPdfDoc(bundle);
  const filename = `Al-Noor-Daily-Report-${bundle.summary.eat.dateKey}.pdf`;
  doc.save(filename);
  return filename;
}
