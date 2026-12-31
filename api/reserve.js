// 상담 예약 접수 → 학원관리 사이트 상담관리(consult_bookings)에 저장
//   저장되면 학원관리 서버(Supabase raon)가 원장님께 알림톡을 보내고, 결과를 예약에 적어 둬요.
//   저장이 안 될 때만 여기서 직접 솔라피 알림톡을 보내요 (예비용)
// 필요한 환경변수 (Vercel → Settings → Environment Variables)
//   SOLAPI_API_KEY, SOLAPI_API_SECRET : 솔라피 API 키
//   SOLAPI_PFID        : 카카오 채널 pfId (KA01PF...)
//   SOLAPI_TEMPLATE_ID : 승인된 알림톡 템플릿 ID (KA01TP...)
//   NOTIFY_TO          : 알림 받을 번호 (예: 01012345678)
//   SOLAPI_FROM        : (선택) 솔라피에 등록된 발신번호. 있으면 알림톡 실패 시 문자로 대체 발송
const crypto = require('crypto');

// 학원관리 사이트(Supabase) — 공개용(publishable) 키라 코드에 있어도 괜찮아요. 홈페이지 신청 저장만 허용돼 있어요.
const SB_URL = 'https://ydhhimahzfxyecbekmsr.supabase.co';
const SB_KEY = 'sb_publishable_pNpYG3tqCz-iYNf_JIGHqw_5PdbqJFR';
async function saveBooking(d) {
  const message = [
    `상담 방법: ${d.method}`, `다른 영어 학습: ${d.other}`, `영어 수준: ${d.level}`, d.memo ? `문의: ${d.memo}` : '',
  ].filter(Boolean).join('\n').slice(0, 1000);
  const r = await fetch(`${SB_URL}/rest/v1/consult_bookings`, {
    method: 'POST',
    headers: { apikey: SB_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({
      student_name: d.name, grade: d.grade || null, school: d.school || null, parent_phone: d.phone,
      preferred_date: d.date, preferred_time: d.method === '전화상담' ? '전화상담' : (d.time || null),
      message, consent: true, source: '홈페이지', status: '대기',
    }),
  });
  if (!r.ok) throw new Error(`save ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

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

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b || {};
  if (b.website) return res.status(200).json({ ok: true }); // 스팸 방지용 숨은 칸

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

  // ① 상담관리에 저장
  let saved = false, saveErr = '';
  try { await saveBooking(d); saved = true; } catch (e) { saveErr = String(e.message || e).slice(0, 200); console.error('Booking save failed', saveErr); }
  if (saved) return res.status(200).json({ ok: true, saved });
  if (missing.length) {
    return res.status(500).json({ ok: false, error: '알림 설정이 아직 완료되지 않았습니다.', missing, detail: saveErr });
  }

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
      if (saved) return res.status(200).json({ ok: true, saved, notified: false });
      return res.status(502).json({ ok: false, error: '접수 알림 전송에 실패했습니다.', detail: [detail, saveErr].filter(Boolean).join(' | ') });
    }
    return res.status(200).json({ ok: true, saved, notified: true });
  } catch (e) {
    console.error('Solapi request failed', e);
    if (saved) return res.status(200).json({ ok: true, saved, notified: false });
    return res.status(502).json({ ok: false, error: '접수 알림 전송에 실패했습니다.', detail: saveErr });
  }
};
