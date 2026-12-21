/**
 * pyOCEAN 작품 접수 서버 (Google Apps Script)
 * - 학생: 갤러리 사이트의 "작품 내기" 양식으로 로그인 없이 제출
 * - 내자마자 갤러리에 바로 나타남
 * - 선생님: 내리고 싶은 작품은 이 구글 시트의 "숨김" 칸에 체크
 * 설치 방법은 apps-script/README.md 참고
 */
const SHEET_NAME = '작품';
const FOLDER_NAME = 'pyOCEAN 작품 사진';
const HEAD = ['접수 시각', '학번 이름', '작품 이름', '한 줄 소개', '센서·부품', '작품 주소', '사진 주소', '작품 설명', '숨김', '좋아요', 'id', '사진 파일 ID', '영상 주소', '영상 파일 ID'];
const COL = Object.fromEntries(HEAD.map((h, i) => [h, i + 1]));
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

/** 처음 한 번 실행: 시트 머리줄, 체크박스, 사진 폴더를 만든다 */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#DDF0F1');
  sh.setFrozenRows(1);
  sh.setColumnWidth(COL['작품 설명'], 320);
  sh.hideColumns(COL['id'], 2);
  getFolder_();
  Logger.log('준비 완료');
}

function getSheet_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (sh) return sh;
  setup(); // 작품 탭이 없으면 새로 만든다
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
}

function getFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const folder = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 갤러리에 보일 작품 목록 (숨김 체크된 작품은 뺀다) */
function doGet(e) {
  const sh = getSheet_();
  const h = sh.getRange(1, COL['숨김']);
  if (h.getValue() === '게시') {
    // 예전 승인 방식(게시 체크) 시트: 게시된 작품은 보이고, 게시 안 된 작품은 숨김으로 바꾼다
    const n = sh.getLastRow() - 1;
    if (n > 0) {
      const g = sh.getRange(2, COL['숨김'], n, 1);
      g.setValues(g.getValues().map(r => [r[0] !== true]));
    }
    h.setValue('숨김');
  } else if (h.getValue() !== '숨김') h.setValue('숨김');
  const hv = sh.getRange(1, COL['영상 주소'], 1, 2);
  if (hv.getValues()[0][0] !== '영상 주소') hv.setValues([['영상 주소', '영상 파일 ID']]); // 예전 시트에 영상 칸 추가
  const rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues() : [];
  const works = rows.filter(r => r[COL['숨김'] - 1] !== true && r[COL['id'] - 1]).map(r => ({
    id: String(r[COL['id'] - 1]),
    student: r[COL['학번 이름'] - 1],
    title: r[COL['작품 이름'] - 1],
    oneLine: r[COL['한 줄 소개'] - 1],
    parts: String(r[COL['센서·부품'] - 1] || '').split(',').map(s => s.trim()).filter(Boolean),
    url: /^https:\/\//.test(r[COL['작품 주소'] - 1]) ? r[COL['작품 주소'] - 1] : '',
    image: r[COL['사진 주소'] - 1] || '',
    video: /^https:\/\//.test(r[COL['영상 주소'] - 1]) ? r[COL['영상 주소'] - 1] : '',
    desc: r[COL['작품 설명'] - 1],
    likes: Number(r[COL['좋아요'] - 1]) || 0,
    date: Utilities.formatDate(new Date(r[COL['접수 시각'] - 1]), 'Asia/Seoul', 'yyyy-MM-dd'),
  }));
  return json_({ ok: true, works: works });
}

/** 작품 제출, 좋아요 */
function doPost(e) {
  let data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: '보낸 내용을 읽지 못했어요.' }); }
  if (data.website) return json_({ ok: true }); // 자동 입력 봇 거르기
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (data.action === 'like') return like_(data);
    if (data.action === 'submit') return submit_(data);
    if (data.action === 'addVideo') return addVideo_(data);
    return json_({ ok: false, error: '알 수 없는 요청이에요.' });
  } finally {
    lock.releaseLock();
  }
}

function submit_(d) {
  let student = clean_(d.student, 20).replace(/^(\d{4})(?=\S)/, '$1 ');
  const title = clean_(d.title, 40);
  const oneLine = clean_(d.oneLine, 80);
  const desc = String(d.desc || '').trim().slice(0, 800);
  if (!/^\d{4} \S{2,}/.test(student)) return json_({ ok: false, error: '학번 네 자리와 이름을 함께 적어 주세요.' });
  if (!title || !oneLine || !desc) return json_({ ok: false, error: '빈 칸을 채워 주세요.' });
  const parts = (Array.isArray(d.parts) ? d.parts : []).map(p => clean_(p, 20)).filter(Boolean).slice(0, 15).join(', ');
  const url = /^https:\/\/\S+$/.test(String(d.url || '').trim()) ? String(d.url).trim().slice(0, 300) : '';

  let imageUrl = '', fileId = '';
  if (d.image && d.image.data) {
    const type = String(d.image.type || '');
    if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return json_({ ok: false, error: '사진은 JPG, PNG 파일로 올려 주세요.' });
    const bytes = Utilities.base64Decode(d.image.data);
    if (bytes.length > MAX_IMAGE_BYTES) return json_({ ok: false, error: '사진이 너무 커요. 4MB 이하로 올려 주세요.' });
    const name = student.replace(/\s/g, '_') + '_' + Date.now() + (type === 'image/png' ? '.png' : '.jpg');
    const file = getFolder_().createFile(Utilities.newBlob(bytes, type, name));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    fileId = file.getId();
    imageUrl = 'https://drive.google.com/thumbnail?id=' + fileId + '&sz=w1600';
  }
  if (!imageUrl) return json_({ ok: false, error: '작동 화면 사진을 올려 주세요.' });
  const v = saveVideo_(d, student);
  if (v.error) return json_({ ok: false, error: v.error });

  const id = Utilities.getUuid().slice(0, 8);
  const sh = getSheet_();
  const row = nextRow_(sh);
  sh.getRange(row, 1, 1, HEAD.length).setValues([[new Date(), student, title, oneLine, parts, url, imageUrl, desc, false, 0, id, fileId, v.url, v.fileId]]);
  sh.getRange(row, COL['숨김']).insertCheckboxes();
  return json_({ ok: true, id: id });
}

/** 영상 파일(드라이브에 저장) 또는 영상 링크(유튜브 등) */
function saveVideo_(d, student) {
  if (d.video && d.video.data) {
    const type = String(d.video.type || '');
    if (!/^video\/(mp4|webm|quicktime)$/.test(type)) return { error: '영상은 MP4, MOV, WEBM 파일로 올려 주세요.' };
    const bytes = Utilities.base64Decode(d.video.data);
    if (bytes.length > MAX_VIDEO_BYTES) return { error: '영상이 너무 커요. 20MB 이하로 올리거나 유튜브 링크를 넣어 주세요.' };
    const ext = type === 'video/webm' ? '.webm' : type === 'video/quicktime' ? '.mov' : '.mp4';
    const file = getFolder_().createFile(Utilities.newBlob(bytes, type, student.replace(/\s/g, '_') + '_' + Date.now() + ext));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return { url: 'https://drive.google.com/file/d/' + file.getId() + '/preview', fileId: file.getId() };
  }
  const link = String(d.videoUrl || '').trim();
  if (link) {
    if (!/^https:\/\/\S+$/.test(link)) return { error: '영상 링크는 https:// 로 시작해야 해요.' };
    return { url: link.slice(0, 300), fileId: '' };
  }
  return { url: '', fileId: '' };
}

/** 이미 낸 작품에 영상 붙이기 (같은 학번 이름일 때만) */
function addVideo_(d) {
  const id = String(d.id || '');
  const student = clean_(d.student, 20).replace(/^(\d{4})(?=\S)/, '$1 ');
  const sh = getSheet_();
  const n = sh.getLastRow() - 1;
  if (n < 1) return json_({ ok: false, error: '작품을 찾지 못했어요.' });
  const rows = sh.getRange(2, 1, n, HEAD.length).getValues();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][COL['id'] - 1]) !== id) continue;
    if (String(rows[i][COL['학번 이름'] - 1]).replace(/\s+/g, ' ').trim() !== student) return json_({ ok: false, error: '작품을 낸 학번 이름과 같아야 영상을 붙일 수 있어요.' });
    const v = saveVideo_(d, student);
    if (v.error) return json_({ ok: false, error: v.error });
    if (!v.url) return json_({ ok: false, error: '영상 파일이나 링크를 넣어 주세요.' });
    sh.getRange(i + 2, COL['영상 주소'], 1, 2).setValues([[v.url, v.fileId]]);
    return json_({ ok: true, video: v.url });
  }
  return json_({ ok: false, error: '작품을 찾지 못했어요.' });
}

/** 학번 이름이 적힌 마지막 줄 바로 아래 (빈 체크박스만 있는 줄은 빈 줄로 본다) */
function nextRow_(sh) {
  const n = Math.max(sh.getLastRow() - 1, 0);
  if (n === 0) return 2;
  const vals = sh.getRange(2, COL['학번 이름'], n, 1).getValues();
  for (let i = vals.length - 1; i >= 0; i--) if (String(vals[i][0]).trim()) return i + 3;
  return 2;
}

function like_(d) {
  const id = String(d.id || '');
  const delta = d.undo ? -1 : 1;
  const sh = getSheet_();
  const n = sh.getLastRow() - 1;
  if (n < 1) return json_({ ok: false });
  const ids = sh.getRange(2, COL['id'], n, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === id) {
      const cell = sh.getRange(i + 2, COL['좋아요']);
      const v = Math.max(0, (Number(cell.getValue()) || 0) + delta);
      cell.setValue(v);
      return json_({ ok: true, likes: v });
    }
  }
  return json_({ ok: false });
}
