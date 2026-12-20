import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  ALL_ENV_VARS,
  SETUP_CHAPTERS,
  WEBHOOK_ENDPOINTS,
  buildEnvTemplateText,
} from './setup-guide-data.ts';

const ESPRESSO: [number, number, number] = [22, 20, 18];
const INK: [number, number, number] = [28, 25, 23];
const MUTED: [number, number, number] = [108, 99, 90];
const BRASS: [number, number, number] = [184, 146, 90];
const EMERALD: [number, number, number] = [20, 89, 62];
const LINEN: [number, number, number] = [242, 239, 233];
const HAIRLINE: [number, number, number] = [226, 219, 208];

interface AutoTableDoc extends jsPDF {
  lastAutoTable?: { finalY: number };
}

export function downloadProductionSetupPdf(): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' }) as AutoTableDoc;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 42;
  const contentWidth = pageWidth - margin * 2;
  const generatedDate = new Date().toLocaleDateString('en-KE', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const ensureSpace = (y: number, needed: number): number => {
    if (y + needed > pageHeight - 54) {
      doc.addPage();
      return 48;
    }
    return y;
  };

  // --- Cover Page ---
  doc.setFillColor(...ESPRESSO);
  doc.rect(0, 0, pageWidth, 218, 'F');
  doc.setFillColor(...BRASS);
  doc.rect(0, 0, pageWidth, 5, 'F');

  doc.setTextColor(...BRASS);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('AL-NOOR ATELIER & TRADE ENGINE  ·  UNLISTED RUNBOOK', margin, 58);

  doc.setTextColor(247, 244, 239);
  doc.setFont('times', 'bold');
  doc.setFontSize(30);
  doc.text('Step-by-Step Production', margin, 108);
  doc.text('Setup Checklist', margin, 142);

  doc.setTextColor(200, 192, 180);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(
    'Exact click-by-click actions, all 32 environment variable keys, webhooks, and copyable .env template.',
    margin,
    176
  );

  // Quick Facts Strip
  let y = 248;
  doc.setFillColor(...LINEN);
  doc.setDrawColor(...HAIRLINE);
  doc.roundedRect(margin, y, contentWidth, 58, 4, 4, 'FD');

  const stats = [
    { label: 'GENERATED', value: generatedDate },
    { label: 'TOTAL KEYS', value: `${ALL_ENV_VARS.length} Env Keys` },
    { label: 'DATABASE', value: 'ai-studio-2bc50ab8 (eu-west2)' },
    { label: 'FIREBASE', value: 'steam-courier-6k4jk' },
  ];
  const colW = contentWidth / stats.length;
  stats.forEach((s, idx) => {
    const x = margin + idx * colW + 12;
    doc.setTextColor(...MUTED);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text(s.label, x, y + 21);
    doc.setTextColor(...INK);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.text(s.value, x, y + 39);
  });

  // Security Box
  y += 78;
  doc.setDrawColor(...EMERALD);
  doc.setFillColor(235, 245, 240);
  doc.roundedRect(margin, y, contentWidth, 42, 4, 4, 'FD');
  doc.setTextColor(...EMERALD);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Security rule: Paste live values only into Settings -> Secrets. Never commit filled .env files.', margin + 12, y + 25);

  // Order of Steps Roadmap
  y += 66;
  doc.setTextColor(...INK);
  doc.setFont('times', 'bold');
  doc.setFontSize(15);
  doc.text('Do These 9 Steps in Order', margin, y);
  y += 8;
  doc.setDrawColor(...HAIRLINE);
  doc.line(margin, y, pageWidth - margin, y);
  y += 18;

  SETUP_CHAPTERS.forEach((ch) => {
    doc.setTextColor(...BRASS);
    doc.setFont('courier', 'bold');
    doc.setFontSize(9.5);
    doc.text(ch.number, margin, y);
    doc.setTextColor(...INK);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(ch.title, margin + 24, y);
    doc.setTextColor(...MUTED);
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.text(`~${ch.estimatedTime}`, pageWidth - margin, y, { align: 'right' });
    y += 13;
    doc.setTextColor(...MUTED);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.text(`Goal: ${ch.goal}`, margin + 24, y);
    y += 19;
  });

  // --- Chapters with Exact Numbered Click-by-Click Lists ---
  doc.addPage();
  y = 48;

  SETUP_CHAPTERS.forEach((ch) => {
    y = ensureSpace(y, 130);

    doc.setTextColor(...BRASS);
    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.text(`CHAPTER ${ch.number}  ·  ~${ch.estimatedTime.toUpperCase()}`, margin, y);
    y += 17;

    doc.setTextColor(...INK);
    doc.setFont('times', 'bold');
    doc.setFontSize(17);
    doc.text(ch.title, margin, y);
    y += 7;
    doc.setDrawColor(...BRASS);
    doc.setLineWidth(1.1);
    doc.line(margin, y, margin + 46, y);
    doc.setDrawColor(...HAIRLINE);
    doc.setLineWidth(0.5);
    doc.line(margin + 46, y, pageWidth - margin, y);
    y += 14;

    doc.setTextColor(...MUTED);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(`Goal: ${ch.goal}`, margin, y);
    y += 18;

    ch.steps.forEach((step) => {
      const actionsHeight = step.actions.reduce((acc, a) => {
        const lines = doc.splitTextToSize(a, contentWidth - 62);
        return acc + lines.length * 11.2 + 3;
      }, 0);
      const keysH = step.keysToSet && step.keysToSet.length > 0 ? 15 : 0;
      const checkLines = doc.splitTextToSize(`Check: ${step.check}`, contentWidth - 46);
      const blockH = 18 + actionsHeight + keysH + checkLines.length * 10.5 + 14;
      y = ensureSpace(y, blockH);

      // Checkbox + Step Number
      doc.setDrawColor(...INK);
      doc.setLineWidth(0.7);
      doc.rect(margin, y - 8, 10, 10);
      doc.setTextColor(...BRASS);
      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.text(step.stepNumber, margin + 17, y);

      // Step Title
      doc.setTextColor(...INK);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text(step.title, margin + 42, y);
      y += 14;

      // Exact short numbered actions
      step.actions.forEach((act, idx) => {
        const lines = doc.splitTextToSize(act, contentWidth - 62);
        doc.setTextColor(...MUTED);
        doc.setFont('courier', 'bold');
        doc.setFontSize(7.8);
        doc.text(`${idx + 1}.`, margin + 44, y);
        doc.setTextColor(...INK);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.6);
        doc.text(lines, margin + 58, y);
        y += lines.length * 11.2 + 3;
      });

      // Keys to paste
      if (step.keysToSet && step.keysToSet.length > 0) {
        y += 2;
        doc.setTextColor(...INK);
        doc.setFont('courier', 'bold');
        doc.setFontSize(7.6);
        doc.text(`Paste into Secrets: ${step.keysToSet.join(', ')}`, margin + 44, y, {
          maxWidth: contentWidth - 48,
        });
        y += 13;
      }

      // Check confirmation
      doc.setTextColor(...EMERALD);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(checkLines, margin + 44, y + 1);
      y += checkLines.length * 10.5 + 8;

      doc.setDrawColor(...HAIRLINE);
      doc.setLineWidth(0.35);
      doc.line(margin + 42, y, pageWidth - margin, y);
      y += 14;
    });

    // Commands
    if (ch.commands && ch.commands.length > 0) {
      ch.commands.forEach((cmd) => {
        const codeLines = doc.splitTextToSize(cmd.code, contentWidth - 20);
        const boxH = codeLines.length * 11 + 22;
        y = ensureSpace(y, boxH + 8);
        doc.setFillColor(...ESPRESSO);
        doc.roundedRect(margin, y - 4, contentWidth, boxH, 3, 3, 'F');
        doc.setTextColor(...BRASS);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.text(cmd.label.toUpperCase(), margin + 10, y + 8);
        doc.setTextColor(247, 244, 239);
        doc.setFont('courier', 'normal');
        doc.setFontSize(8);
        doc.text(codeLines, margin + 10, y + 21);
        y += boxH + 10;
      });
    }

    // Chapter Variable Table
    if (ch.relatedGroup) {
      const subset = ALL_ENV_VARS.filter((v) => v.group === ch.relatedGroup);
      if (subset.length > 0) {
        y = ensureSpace(y, 70);
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [['Variable Key', 'Level', 'Example', 'Where to Get It']],
          body: subset.map((v) => [v.key, v.requirement, v.example, v.whereToGet]),
          styles: {
            fontSize: 7.4,
            cellPadding: 4.5,
            textColor: INK,
            lineColor: HAIRLINE,
            lineWidth: 0.4,
            overflow: 'linebreak',
          },
          headStyles: {
            fillColor: ESPRESSO,
            textColor: [247, 244, 239],
            fontSize: 7.4,
            fontStyle: 'bold',
          },
          alternateRowStyles: { fillColor: [250, 248, 245] },
          columnStyles: {
            0: { font: 'courier', fontStyle: 'bold', cellWidth: 130 },
            1: { cellWidth: 58 },
            2: { cellWidth: 120 },
            3: { cellWidth: 'auto' },
          },
        });
        y = (doc.lastAutoTable?.finalY ?? y) + 22;
      }
    } else {
      y += 14;
    }
  });

  // --- Appendix A: ALL 32 Environment Variable Keys ---
  doc.addPage();
  doc.setTextColor(...BRASS);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.text('APPENDIX A', margin, 48);
  doc.setTextColor(...INK);
  doc.setFont('times', 'bold');
  doc.setFontSize(18);
  doc.text(`All ${ALL_ENV_VARS.length} Environment Variable Keys`, margin, 68);

  autoTable(doc, {
    startY: 82,
    margin: { left: margin, right: margin },
    head: [['Group', 'Variable Key', 'Level', 'Where to Get It', 'Purpose']],
    body: ALL_ENV_VARS.map((v) => [v.group, v.key, v.requirement, v.whereToGet, v.purpose]),
    styles: {
      fontSize: 6.9,
      cellPadding: 4.2,
      textColor: INK,
      lineColor: HAIRLINE,
      lineWidth: 0.4,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: ESPRESSO,
      textColor: [247, 244, 239],
      fontSize: 7.2,
      fontStyle: 'bold',
    },
    alternateRowStyles: { fillColor: [250, 248, 245] },
    columnStyles: {
      0: { cellWidth: 74 },
      1: { font: 'courier', fontStyle: 'bold', cellWidth: 120 },
      2: { cellWidth: 52 },
      3: { cellWidth: 120 },
      4: { cellWidth: 'auto' },
    },
  });

  // --- Appendix B: Webhooks ---
  y = (doc.lastAutoTable?.finalY ?? 120) + 26;
  y = ensureSpace(y, 150);
  doc.setTextColor(...BRASS);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.text('APPENDIX B', margin, y);
  y += 18;
  doc.setTextColor(...INK);
  doc.setFont('times', 'bold');
  doc.setFontSize(16);
  doc.text('Webhook & Operational URLs', margin, y);
  y += 12;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    head: [['Method', 'Endpoint Path', 'Auth / Token', 'Purpose']],
    body: WEBHOOK_ENDPOINTS.map((w) => [w.method, w.path, w.auth, w.purpose]),
    styles: {
      fontSize: 7.4,
      cellPadding: 5,
      textColor: INK,
      lineColor: HAIRLINE,
      lineWidth: 0.4,
    },
    headStyles: {
      fillColor: EMERALD,
      textColor: [255, 255, 255],
      fontSize: 7.4,
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { font: 'courier', fontStyle: 'bold', cellWidth: 46 },
      1: { font: 'courier', cellWidth: 162 },
      2: { cellWidth: 132 },
      3: { cellWidth: 'auto' },
    },
  });

  // --- Appendix C: .env Template ---
  doc.addPage();
  doc.setTextColor(...BRASS);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.text('APPENDIX C', margin, 48);
  doc.setTextColor(...INK);
  doc.setFont('times', 'bold');
  doc.setFontSize(16);
  doc.text('Copy-Paste .env Template', margin, 68);

  const envLines = buildEnvTemplateText().split('\n');
  let ey = 90;
  doc.setFont('courier', 'normal');
  doc.setFontSize(6.8);
  envLines.forEach((line) => {
    ey = ensureSpace(ey, 12);
    if (line.startsWith('# ===')) {
      doc.setTextColor(...EMERALD);
      doc.setFont('courier', 'bold');
    } else if (line.startsWith('#')) {
      doc.setTextColor(...MUTED);
      doc.setFont('courier', 'normal');
    } else {
      doc.setTextColor(...INK);
      doc.setFont('courier', 'bold');
    }
    doc.text(doc.splitTextToSize(line || ' ', contentWidth), margin, ey);
    ey += 9.2;
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    if (i === 1) continue;
    doc.setDrawColor(...HAIRLINE);
    doc.setLineWidth(0.5);
    doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);
    doc.setTextColor(...MUTED);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text('Al-Noor Atelier & Trade Engine  ·  Step-by-Step Setup Checklist', margin, pageHeight - 23);
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - margin, pageHeight - 23, { align: 'right' });
  }

  doc.save('Al-Noor-Atelier-Production-Setup-Guide.pdf');
}
