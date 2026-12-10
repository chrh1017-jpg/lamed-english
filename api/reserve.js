// 상담 예약 접수 → 솔라피 알림톡으로 원장님께 알림
// 필요한 환경변수 (Vercel → Settings → Environment Variables)
//   SOLAPI_API_KEY, SOLAPI_API_SECRET : 솔라피 API 키
//   SOLAPI_PFID        : 카카오 채널 pfId (KA01PF...)
//   SOLAPI_TEMPLATE_ID : 승인된 알림톡 템플릿 ID (KA01TP...)
//   NOTIFY_TO          : 알림 받을 번호 (예: 01012345678)
//   SOLAPI_FROM        : (선택) 솔라피에 등록된 발신번호. 있으면 알림톡 실패 시 문자로 대체 발송
const crypto = require('crypto');

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const orDash = v => (v && v.length ? v : '-');
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];

function authHeader(key, secret) {
  const date = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const salt = crypto.randomBytes(16).toString('hex');
  const signature = crypto.createHmac('sha256', secret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${key}, date=${date}, salt=${salt}, signature=${signature}`;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'POST만 가능합니다.' }); }

  const env = n => (process.env[n] || '').trim();
  const key = env('SOLAPI_API_KEY'), secret = env('SOLAPI_API_SECRET'), pfId = env('SOLAPI_PFID'),
        templateId = env('SOLAPI_TEMPLATE_ID'), NOTIFY_TO = env('NOTIFY_TO'), SOLAPI_FROM = env('SOLAPI_FROM');
  const missing = ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_PFID', 'SOLAPI_TEMPLATE_ID', 'NOTIFY_TO'].filter(n => !env(n));
  if (missing.length) {
    return res.status(500).json({ ok: false, error: '알림 설정이 아직 완료되지 않았습니다.', missing });
  }

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b || {};
  if (b.website) return res.status(200).json({ ok: true }); // 스팸 방지용 숨은 칸
  if (b.diag === 'sig') { // 임시 점검: 실제 발송 없이 솔라피 인증만 확인 (잘못된 번호로 요청)
    const r = await fetch('https://api.solapi.com/messages/v4/send-many/detail', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: authHeader(key, secret) },
      body: JSON.stringify({ messages: [{ to: '000', kakaoOptions: { pfId, templateId, disableSms: true } }] }),
    });
    const data = await r.json().catch(() => ({}));
    const f = (data.failedMessageList || [])[0] || {};
    return res.status(200).json({ diag: [r.status, data.errorCode, data.errorMessage, f.statusCode, f.statusMessage].filter(Boolean).join(' / ') });
  }

  const d = {
    method: clean(b.method, 10), name: clean(b.name, 40), grade: clean(b.grade, 20),
    school: clean(b.school, 40), phone: clean(b.phone, 20), date: clean(b.date, 10),
    time: clean(b.time, 10), other: clean(b.other, 5), level: clean(b.level, 40), memo: clean(b.memo, 300),
  };
  if (!['방문상담', '전화상담'].includes(d.method)) return res.status(400).json({ ok: false, error: '상담 방법을 확인해 주세요.' });
  if (!d.name || !d.grade || !d.level || !d.other) return res.status(400).json({ ok: false, error: '필수 항목을 입력해 주세요.' });
  if (!/^01[0-9]-?\d{3,4}-?\d{4}$/.test(d.phone)) return res.status(400).json({ ok: false, error: '연락처를 확인해 주세요.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return res.status(400).json({ ok: false, error: '날짜를 확인해 주세요.' });
  const day = DAYS[new Date(d.date + 'T12:00:00Z').getUTCDay()];

  const message = {
    to: NOTIFY_TO.replace(/\D/g, ''),
    kakaoOptions: {
      pfId, templateId,
      disableSms: !SOLAPI_FROM,
      variables: {
        '#{상담방법}': d.method,
        '#{희망날짜}': `${d.date} (${day})`,
        '#{희망시간}': orDash(d.time),
        '#{학생이름}': d.name,
        '#{학년}': d.grade,
        '#{학교}': orDash(d.school),
        '#{연락처}': d.phone,
        '#{타학습여부}': d.other,
        '#{영어수준}': d.level,
        '#{문의내용}': orDash(d.memo),
      },
    },
  };
  if (SOLAPI_FROM) message.from = SOLAPI_FROM.replace(/\D/g, '');

  try {
    const r = await fetch('https://api.solapi.com/messages/v4/send-many/detail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader(key, secret) },
      body: JSON.stringify({ messages: [message] }),
    });
    const data = await r.json().catch(() => ({}));
    const failed = Array.isArray(data.failedMessageList) ? data.failedMessageList : [];
    if (!r.ok || failed.length) {
      console.error('Solapi error', r.status, JSON.stringify(data).slice(0, 1500));
      const f = failed[0] || {};
      const detail = [r.status, data.errorCode, data.errorMessage, f.statusCode, f.statusMessage].filter(Boolean).join(' / ').slice(0, 300);
      return res.status(502).json({ ok: false, error: '접수 알림 전송에 실패했습니다.', detail });
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('Solapi request failed', e);
    return res.status(502).json({ ok: false, error: '접수 알림 전송에 실패했습니다.' });
  }
};
