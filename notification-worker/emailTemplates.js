// notification-worker/emailTemplates.js

const BRAND_NAME = 'RentalP2P';
const BRAND_PRIMARY = '#1a6b4a';
const BRAND_DARK = '#0f172a';
const TEXT_MUTED = '#475569';
const BORDER_COLOR = '#e2e8f0';
const BG_OUTER = '#f1f5f9';
const BG_CARD = '#ffffff';
const BG_SUBTLE = '#f8fafc';

const escapeHtml = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const formatDate = (dateInput) => {
  if (!dateInput) return '—';
  const dt = new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('vi-VN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
};

const formatCurrency = (amount) => `${Number(amount || 0).toLocaleString('vi-VN')} VNĐ`;

const renderKeyValueRows = (rows = []) => {
  const validRows = rows.filter((row) => row && row.label);
  if (validRows.length === 0) return '';

  const trHtml = validRows.map((row, idx) => {
    const borderBottom = idx < validRows.length - 1 ? `border-bottom:1px solid ${BORDER_COLOR};` : '';
    const valueWeight = row.emphasis ? '700' : '500';
    const valueColor = row.emphasisColor || BRAND_DARK;
    return `
      <tr>
        <td style="padding:10px 14px;${borderBottom}color:${TEXT_MUTED};font-size:13px;width:38%;vertical-align:top;">
          ${escapeHtml(row.label)}
        </td>
        <td style="padding:10px 14px;${borderBottom}color:${valueColor};font-size:13px;font-weight:${valueWeight};vertical-align:top;">
          ${escapeHtml(row.value)}
        </td>
      </tr>`;
  }).join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background:${BG_SUBTLE};border:1px solid ${BORDER_COLOR};border-radius:8px;margin:16px 0;overflow:hidden;">
      ${trHtml}
    </table>`;
};

const renderEmailLayout = ({
  preheader = '',
  badgeText = '',
  accentColor = BRAND_PRIMARY,
  title = '',
  greetingHtml = '',
  bodyHtml = '',
  calloutHtml = '',
  ctaText = '',
  ctaUrl = '',
  footerNoteHtml = ''
}) => {
  const safePreheader = escapeHtml(preheader || title);
  const safeTitle = escapeHtml(title);
  const safeBadge = escapeHtml(badgeText);
  const safeCtaUrl = escapeHtml(ctaUrl);
  const safeCtaText = escapeHtml(ctaText);

  const badgeBlock = safeBadge
    ? `<div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${accentColor}1a;color:${accentColor};font-size:12px;font-weight:700;letter-spacing:0.3px;margin-bottom:12px;">${safeBadge}</div>`
    : '';

  const calloutBlock = calloutHtml
    ? `<div style="padding:14px 16px;border-left:4px solid ${accentColor};background:${BG_SUBTLE};border-radius:0 8px 8px 0;margin:16px 0;font-size:14px;color:${BRAND_DARK};">${calloutHtml}</div>`
    : '';

  const ctaBlock = safeCtaText && safeCtaUrl
    ? `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 8px 0;">
        <tr>
          <td align="center" bgcolor="${accentColor}" style="border-radius:8px;">
            <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer"
              style="display:inline-block;padding:12px 24px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;">
              ${safeCtaText}
            </a>
          </td>
        </tr>
      </table>`
    : '';

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:${BG_OUTER};font-family:Arial,Helvetica,sans-serif;color:${BRAND_DARK};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${BG_OUTER};padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${BG_CARD};border-radius:12px;border:1px solid ${BORDER_COLOR};overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background-color:${BRAND_PRIMARY};padding:20px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="color:#ffffff;font-size:20px;font-weight:700;letter-spacing:0.2px;">
                    ${BRAND_NAME}
                  </td>
                  <td align="right" style="color:#d1fae5;font-size:12px;">
                    Nền tảng thuê đồ P2P an toàn
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:28px;line-height:1.65;font-size:14px;color:${BRAND_DARK};">
              ${badgeBlock}
              <h1 style="margin:0 0 14px 0;font-size:20px;line-height:1.35;color:${BRAND_DARK};">${safeTitle}</h1>
              <p style="margin:0 0 14px 0;">${greetingHtml}</p>
              ${bodyHtml}
              ${calloutBlock}
              ${ctaBlock}
              ${footerNoteHtml ? `<div style="margin-top:16px;font-size:12px;color:${TEXT_MUTED};line-height:1.6;">${footerNoteHtml}</div>` : ''}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:${BG_SUBTLE};border-top:1px solid ${BORDER_COLOR};padding:18px 28px;font-size:12px;color:${TEXT_MUTED};line-height:1.6;">
              <div style="font-weight:700;color:${BRAND_DARK};margin-bottom:4px;">${BRAND_NAME} Team</div>
              <div>Email này được gửi tự động từ hệ thống ${BRAND_NAME}. Vui lòng không trả lời trực tiếp email này.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const buildForgotPasswordEmail = ({ fullName, resetUrl, expiresMinutes = 10 }) => {
  const safeName = escapeHtml(fullName || 'bạn');
  const safeUrl = escapeHtml(resetUrl);
  const subject = `[${BRAND_NAME}] Yêu cầu đặt lại mật khẩu tài khoản`;

  const html = renderEmailLayout({
    preheader: `Liên kết đặt lại mật khẩu có hiệu lực trong ${expiresMinutes} phút.`,
    badgeText: 'BẢO MẬT TÀI KHOẢN',
    accentColor: BRAND_PRIMARY,
    title: 'Đặt lại mật khẩu của bạn',
    greetingHtml: `Xin chào <strong>${safeName}</strong>,`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">
        Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản ${BRAND_NAME} của bạn.
        Nhấn vào nút bên dưới để thiết lập mật khẩu mới.
      </p>`,
    calloutHtml: `
      <strong>Lưu ý bảo mật:</strong> Liên kết này chỉ sử dụng được một lần và sẽ tự động hết hạn sau
      <strong>${expiresMinutes} phút</strong>. Nếu bạn không gửi yêu cầu này, hãy bỏ qua email — mật khẩu hiện tại của bạn vẫn an toàn.`,
    ctaText: 'Đặt lại mật khẩu',
    ctaUrl: resetUrl,
    footerNoteHtml: `Nếu nút trên không hoạt động, hãy sao chép và dán đường dẫn sau vào trình duyệt:<br/>
      <a href="${safeUrl}" style="color:${BRAND_PRIMARY};word-break:break-all;">${safeUrl}</a>`
  });

  const text = [
    `Xin chào ${fullName || 'bạn'},`,
    '',
    `Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản ${BRAND_NAME} của bạn.`,
    `Vui lòng truy cập đường dẫn sau để đặt lại mật khẩu (hiệu lực ${expiresMinutes} phút):`,
    resetUrl,
    '',
    'Nếu bạn không yêu cầu đặt lại mật khẩu, vui lòng bỏ qua email này.',
    '',
    `Trân trọng,`,
    `${BRAND_NAME} Team`
  ].join('\n');

  return { subject, html, text };
};

const buildNewRentalRequestEmail = ({ owner, renter, item, rental, rentalUrl }) => {
  const itemName = item?.name || 'Vật phẩm';
  const rentalCode = rental?.code || String(rental?._id || '');
  const subject = `[${BRAND_NAME}] Yêu cầu thuê mới: "${itemName}"`;

  const detailsTable = renderKeyValueRows([
    { label: 'Mã đơn thuê', value: rentalCode },
    { label: 'Vật phẩm', value: itemName, emphasis: true },
    { label: 'Người thuê', value: `${renter?.fullName || '—'} (${renter?.email || '—'})` },
    { label: 'Thời gian thuê', value: `${formatDate(rental?.startDate)} → ${formatDate(rental?.endDate)}` },
    { label: 'Phí thuê', value: formatCurrency(rental?.rentalFee) },
    { label: 'Tiền đặt cọc', value: formatCurrency(rental?.depositAmount) },
    { label: 'Tổng thanh toán', value: formatCurrency(rental?.totalAmount), emphasis: true, emphasisColor: BRAND_PRIMARY },
    { label: 'Ghi chú từ người thuê', value: rental?.note || 'Không có' }
  ]);

  const html = renderEmailLayout({
    preheader: `${renter?.fullName || 'Khách hàng'} vừa gửi yêu cầu thuê "${itemName}".`,
    badgeText: 'YÊU CẦU THUÊ MỚI',
    accentColor: '#0284c7',
    title: 'Bạn có một yêu cầu thuê mới',
    greetingHtml: `Xin chào <strong>${escapeHtml(owner?.fullName || 'bạn')}</strong>,`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">
        Vật phẩm <strong>${escapeHtml(itemName)}</strong> của bạn vừa nhận được yêu cầu thuê mới đã hoàn tất bước thanh toán ký quỹ.
        Vui lòng kiểm tra thông tin và xác nhận đơn thuê sớm nhất có thể.
      </p>
      ${detailsTable}`,
    ctaText: 'Xem & xử lý yêu cầu',
    ctaUrl: rentalUrl
  });

  const text = [
    `Xin chào ${owner?.fullName || 'bạn'},`,
    '',
    `Bạn có yêu cầu thuê mới cho vật phẩm "${itemName}" (Mã đơn: ${rentalCode}).`,
    `- Người thuê: ${renter?.fullName || '—'} (${renter?.email || '—'})`,
    `- Thời gian: ${formatDate(rental?.startDate)} -> ${formatDate(rental?.endDate)}`,
    `- Phí thuê: ${formatCurrency(rental?.rentalFee)}`,
    `- Tiền cọc: ${formatCurrency(rental?.depositAmount)}`,
    `- Tổng thanh toán: ${formatCurrency(rental?.totalAmount)}`,
    `- Ghi chú: ${rental?.note || 'Không có'}`,
    '',
    `Xem và xử lý tại: ${rentalUrl}`,
    '',
    `Trân trọng,`,
    `${BRAND_NAME} Team`
  ].join('\n');

  return { subject, html, text };
};

const buildRentalStatusChangedEmail = ({ renter, owner, item, rental, status, rentalUrl }) => {
  const effectiveStatus = status || rental?.status || '';
  const itemName = item?.name || 'Vật phẩm';
  const rentalCode = rental?.code || String(rental?._id || '');
  const periodText = `${formatDate(rental?.startDate)} → ${formatDate(rental?.endDate)}`;

  const configs = {
    confirmed: {
      accentColor: '#16a34a',
      badgeText: 'ĐÃ XÁC NHẬN',
      title: 'Đơn thuê đã được chủ sở hữu chấp nhận',
      subject: `[${BRAND_NAME}] Đơn thuê "${itemName}" đã được chấp nhận`,
      preheader: `Hợp đồng điện tử cho "${itemName}" đã sẵn sàng để ký kết.`,
      calloutHtml: `
        <strong>Bước tiếp theo:</strong> Hợp đồng điện tử đã sẵn sàng. Vui lòng mở chi tiết đơn thuê để ký hợp đồng trước khi tiến hành giao nhận vật phẩm.`,
      bodyText: `Chủ sở hữu đã chấp nhận yêu cầu thuê "${itemName}" (${periodText}). Sau khi cả hai bên ký đầy đủ hợp đồng điện tử, bạn có thể tiến hành bước nhận đồ.`,
      ctaText: 'Mở đơn thuê & ký hợp đồng'
    },
    rejected: {
      accentColor: '#dc2626',
      badgeText: 'ĐÃ TỪ CHỐI',
      title: 'Đơn thuê đã bị từ chối',
      subject: `[${BRAND_NAME}] Đơn thuê "${itemName}" đã bị từ chối`,
      preheader: `Yêu cầu thuê "${itemName}" không được chấp nhận.`,
      calloutHtml: rental?.paymentStatus === 'refunded'
        ? 'Khoản thanh toán ký quỹ của bạn đã được ghi nhận ở trạng thái <strong>đã hoàn tiền</strong> trên hệ thống.'
        : 'Bạn có thể tìm kiếm các vật phẩm tương tự khác đang sẵn sàng cho thuê trên sàn.',
      bodyText: `Rất tiếc, yêu cầu thuê vật phẩm "${itemName}" (${periodText}) đã bị chủ sở hữu từ chối.`,
      ctaText: 'Xem chi tiết đơn thuê'
    },
    cancelled: {
      accentColor: '#d97706',
      badgeText: 'ĐÃ HỦY ĐƠN',
      title: 'Đơn thuê đã được hủy',
      subject: `[${BRAND_NAME}] Đơn thuê "${itemName}" đã bị hủy`,
      preheader: `Đơn thuê "${itemName}" (${rentalCode}) đã chuyển sang trạng thái đã hủy.`,
      calloutHtml: [
        rental?.cancelReason ? `<strong>Lý do hủy:</strong> ${escapeHtml(rental.cancelReason)}` : '',
        rental?.paymentStatus === 'refunded'
          ? 'Khoản thanh toán ký quỹ đã được hệ thống cập nhật trạng thái <strong>hoàn tiền</strong>.'
          : ''
      ].filter(Boolean).join('<br/>') || 'Đơn thuê đã được hủy trước bước bàn giao vật phẩm.',
      bodyText: `Đơn thuê vật phẩm "${itemName}" (${periodText}) đã được hủy trên hệ thống.`,
      ctaText: 'Xem chi tiết đơn thuê'
    },
    in_progress: {
      accentColor: '#0284c7',
      badgeText: 'ĐANG THUÊ',
      title: 'Xác nhận bàn giao đồ thành công',
      subject: `[${BRAND_NAME}] Đơn thuê "${itemName}" đã bắt đầu`,
      preheader: `Biên bản bàn giao đã được hai bên xác nhận. Chúc bạn sử dụng vật phẩm hiệu quả!`,
      calloutHtml: `
        Biên bản bàn giao nhận đồ cho <strong>${escapeHtml(itemName)}</strong> đã được hai bên xác nhận.
        Vui lòng bảo quản vật phẩm cẩn thận và hoàn trả đúng hạn vào ngày <strong>${escapeHtml(formatDate(rental?.endDate))}</strong>.`,
      bodyText: `Đơn thuê vật phẩm "${itemName}" đã chính thức chuyển sang trạng thái Đang thuê.`,
      ctaText: 'Theo dõi đơn thuê'
    },
    completed: {
      accentColor: '#16a34a',
      badgeText: 'HOÀN TẤT',
      title: 'Đơn thuê đã hoàn thành thành công',
      subject: `[${BRAND_NAME}] Đơn thuê "${itemName}" đã hoàn tất`,
      preheader: `Cảm ơn bạn đã hoàn tất giao dịch thuê "${itemName}".`,
      calloutHtml: `
        Hai bên đã xác nhận hoàn trả vật phẩm thành công. Bạn có <strong>7 ngày</strong> để gửi đánh giá trải nghiệm giao dịch và góp phần xây dựng điểm uy tín cộng đồng.`,
      bodyText: `Giao dịch thuê vật phẩm "${itemName}" (${periodText}) đã hoàn tất. Hợp đồng điện tử kèm Phụ lục Bàn giao & Hoàn trả cũng sẽ được gửi qua email đính kèm PDF.`,
      ctaText: 'Xem đơn & gửi đánh giá'
    },
    disputed: {
      accentColor: '#dc2626',
      badgeText: 'TRANH CHẤP',
      title: 'Đơn thuê đang trong trạng thái tranh chấp',
      subject: `[${BRAND_NAME}] Cập nhật tranh chấp đơn thuê "${itemName}"`,
      preheader: `Đơn thuê "${itemName}" hiện đang tạm đóng băng để xử lý khiếu nại.`,
      calloutHtml: 'Đơn thuê đang tạm đóng băng trong thời gian hai bên trao đổi hòa giải hoặc chờ quản trị viên xem xét.',
      bodyText: `Trạng thái đơn thuê "${itemName}" (${periodText}) đã chuyển sang Đang tranh chấp.`,
      ctaText: 'Xem chi tiết tranh chấp'
    }
  };

  const cfg = configs[effectiveStatus] || {
    accentColor: '#475569',
    badgeText: 'CẬP NHẬT ĐƠN THUÊ',
    title: 'Cập nhật trạng thái đơn thuê',
    subject: `[${BRAND_NAME}] Cập nhật đơn thuê "${itemName}"`,
    preheader: `Đơn thuê "${itemName}" vừa có cập nhật trạng thái mới.`,
    calloutHtml: `Trạng thái hiện tại của đơn thuê: <strong>${escapeHtml(effectiveStatus || 'Đã cập nhật')}</strong>.`,
    bodyText: `Đơn thuê vật phẩm "${itemName}" (${periodText}) vừa có cập nhật mới trên hệ thống.`,
    ctaText: 'Xem chi tiết đơn thuê'
  };

  const detailsTable = renderKeyValueRows([
    { label: 'Mã đơn thuê', value: rentalCode },
    { label: 'Vật phẩm', value: itemName, emphasis: true },
    { label: 'Thời gian thuê', value: periodText },
    { label: 'Tổng giá trị', value: formatCurrency(rental?.totalAmount) }
  ]);

  const greetingHtml = effectiveStatus === 'cancelled' && owner?.fullName && renter?.fullName
    ? `Xin chào <strong>${escapeHtml(renter.fullName)}</strong> và <strong>${escapeHtml(owner.fullName)}</strong>,`
    : `Xin chào <strong>${escapeHtml(renter?.fullName || 'bạn')}</strong>,`;

  const html = renderEmailLayout({
    preheader: cfg.preheader,
    badgeText: cfg.badgeText,
    accentColor: cfg.accentColor,
    title: cfg.title,
    greetingHtml,
    bodyHtml: `<p style="margin:0 0 12px 0;">${escapeHtml(cfg.bodyText)}</p>${detailsTable}`,
    calloutHtml: cfg.calloutHtml,
    ctaText: cfg.ctaText,
    ctaUrl: rentalUrl
  });

  const text = [
    effectiveStatus === 'cancelled' && owner?.fullName && renter?.fullName
      ? `Xin chào ${renter.fullName} và ${owner.fullName},`
      : `Xin chào ${renter?.fullName || 'bạn'},`,
    '',
    cfg.title,
    cfg.bodyText,
    `- Mã đơn thuê: ${rentalCode}`,
    `- Vật phẩm: ${itemName}`,
    `- Thời gian thuê: ${periodText}`,
    `- Tổng giá trị: ${formatCurrency(rental?.totalAmount)}`,
    rental?.cancelReason && effectiveStatus === 'cancelled' ? `- Lý do hủy: ${rental.cancelReason}` : '',
    '',
    `Xem chi tiết tại: ${rentalUrl}`,
    '',
    `Trân trọng,`,
    `${BRAND_NAME} Team`
  ].filter((line) => line !== undefined && line !== null).join('\n');

  return { subject: cfg.subject, html, text };
};

const buildContractSignedEmail = ({ owner, renter, contract, rental, rentalUrl }) => {
  const itemName = contract?.itemInfo?.name || 'Vật phẩm';
  const rentalCode = rental?.code || String(rental?._id || '');
  const subject = `[${BRAND_NAME}] Hợp đồng điện tử đã ký kết: "${itemName}"`;

  const detailsTable = renderKeyValueRows([
    { label: 'Mã đơn thuê', value: rentalCode },
    { label: 'Vật phẩm', value: itemName, emphasis: true },
    { label: 'Chủ sở hữu (Bên A)', value: owner?.fullName || '—' },
    { label: 'Người thuê (Bên B)', value: renter?.fullName || '—' },
    { label: 'Thời gian thuê', value: `${formatDate(contract?.rentalPeriod?.startDate)} → ${formatDate(contract?.rentalPeriod?.endDate)}` }
  ]);

  const html = renderEmailLayout({
    preheader: `Hợp đồng điện tử cho "${itemName}" đã được hai bên ký kết thành công (đính kèm PDF).`,
    badgeText: 'HỢP ĐỒNG ĐIỆN TỬ',
    accentColor: BRAND_PRIMARY,
    title: 'Ký kết hợp đồng điện tử thành công',
    greetingHtml: `Xin chào <strong>${escapeHtml(owner?.fullName || 'Bên A')}</strong> và <strong>${escapeHtml(renter?.fullName || 'Bên B')}</strong>,`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">
        Hai bên đã hoàn tất ký kết hợp đồng điện tử cho đơn thuê vật phẩm <strong>${escapeHtml(itemName)}</strong>.
        Tệp PDF hợp đồng chính thức được đính kèm trong email này để hai bên lưu trữ và đối chiếu khi bàn giao đồ.
      </p>
      ${detailsTable}`,
    calloutHtml: 'Vui lòng tiến hành giao nhận vật phẩm đúng hẹn, chụp ảnh minh chứng và xác nhận biên bản bàn giao ngay trên hệ thống.',
    ctaText: 'Mở đơn thuê trên hệ thống',
    ctaUrl: rentalUrl
  });

  const text = [
    `Xin chào ${owner?.fullName || 'Bên A'} và ${renter?.fullName || 'Bên B'},`,
    '',
    `Hai bên đã hoàn tất ký kết hợp đồng điện tử cho vật phẩm "${itemName}" (Mã đơn: ${rentalCode}).`,
    'Tệp PDF hợp đồng chính thức được đính kèm trong email này.',
    `Mở đơn thuê tại: ${rentalUrl}`,
    '',
    `Trân trọng,`,
    `${BRAND_NAME} Team`
  ].join('\n');

  return { subject, html, text };
};

const buildContractCompletedEmail = ({ owner, renter, contract, rental, rentalUrl }) => {
  const itemName = contract?.itemInfo?.name || 'Vật phẩm';
  const rentalCode = rental?.code || String(rental?._id || '');
  const subject = `[${BRAND_NAME}] Hợp đồng hoàn tất kèm Phụ lục bàn giao: "${itemName}"`;

  const detailsTable = renderKeyValueRows([
    { label: 'Mã đơn thuê', value: rentalCode },
    { label: 'Vật phẩm', value: itemName, emphasis: true },
    { label: 'Chủ sở hữu (Bên A)', value: owner?.fullName || '—' },
    { label: 'Người thuê (Bên B)', value: renter?.fullName || '—' },
    { label: 'Tài liệu đính kèm', value: 'Hợp đồng điện tử + Phụ lục Bàn giao & Hoàn trả (PDF)', emphasis: true, emphasisColor: BRAND_PRIMARY }
  ]);

  const html = renderEmailLayout({
    preheader: `Giao dịch thuê "${itemName}" đã hoàn tất. Đính kèm hợp đồng PDF đầy đủ phụ lục.`,
    badgeText: 'GIAO DỊCH HOÀN TẤT',
    accentColor: '#16a34a',
    title: 'Giao dịch hoàn tất & Hợp đồng lưu trữ',
    greetingHtml: `Xin chào <strong>${escapeHtml(owner?.fullName || 'Bên A')}</strong> và <strong>${escapeHtml(renter?.fullName || 'Bên B')}</strong>,`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">
        Đơn thuê vật phẩm <strong>${escapeHtml(itemName)}</strong> đã hoàn thành và được cả hai bên xác nhận tình trạng hoàn trả thành công.
        Đính kèm email là bản hợp đồng điện tử hoàn chỉnh kèm theo <strong>Phụ lục Bàn giao &amp; Hoàn trả</strong>.
      </p>
      ${detailsTable}`,
    calloutHtml: `Cảm ơn hai bên đã tin tưởng sử dụng ${BRAND_NAME}. Đừng quên để lại đánh giá trong vòng <strong>7 ngày</strong> để cộng đồng ngày càng minh bạch hơn!`,
    ctaText: 'Xem chi tiết giao dịch',
    ctaUrl: rentalUrl
  });

  const text = [
    `Xin chào ${owner?.fullName || 'Bên A'} và ${renter?.fullName || 'Bên B'},`,
    '',
    `Đơn thuê vật phẩm "${itemName}" (Mã đơn: ${rentalCode}) đã hoàn tất thành công.`,
    'Đính kèm email là bản hợp đồng điện tử chính thức kèm Phụ lục Bàn giao & Hoàn trả (PDF).',
    `Xem chi tiết giao dịch tại: ${rentalUrl}`,
    '',
    `Trân trọng,`,
    `${BRAND_NAME} Team`
  ].join('\n');

  return { subject, html, text };
};

module.exports = {
  BRAND_NAME,
  escapeHtml,
  formatDate,
  formatCurrency,
  renderEmailLayout,
  buildForgotPasswordEmail,
  buildNewRentalRequestEmail,
  buildRentalStatusChangedEmail,
  buildContractSignedEmail,
  buildContractCompletedEmail
};
