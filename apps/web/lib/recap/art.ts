// Drawings for the year recap (Tổng kết năm): SVG strings, so the same code feeds the
// slides and the canvas of the share picture. Only colours and numbers go in here:
// shop data must never be put in these strings, they are set as raw HTML.
import type { RecapLook } from './looks'

/** 100×100 glyphs: c = main colour, d = detail colour */
const GLYPHS = {
  flower: (c,d) =>`<g fill="${c}"><circle cx="50" cy="26" r="23"/><circle cx="74" cy="50" r="23"/><circle cx="50" cy="74" r="23"/><circle cx="26" cy="50" r="23"/></g><circle cx="50" cy="50" r="11" fill="${d}"/>`,
  star: (c) =>`<path d="M50 4c5 32 14 41 46 46-32 5-41 14-46 46-5-32-14-41-46-46 32-5 41-14 46-46z" fill="${c}"/>`,
  bean: (c,d) =>`<g transform="rotate(35 50 50)"><ellipse cx="50" cy="50" rx="31" ry="44" fill="${c}"/><path d="M50 7c-17 26 17 58 0 86" fill="none" stroke="${d}" stroke-width="7" stroke-linecap="round"/></g>`,
  cup: (c,d) =>`<path d="M14 34h58v32a22 22 0 0 1-22 22H36a22 22 0 0 1-22-22z" fill="${c}"/><path d="M72 42h7a12 12 0 0 1 0 26h-9" fill="none" stroke="${c}" stroke-width="8"/><path d="M32 24c-5-8 5-10 0-18M52 24c-5-8 5-10 0-18" fill="none" stroke="${d}" stroke-width="6" stroke-linecap="round"/>`,
  glass: (c,d) =>`<path d="M22 24h56l-8 70H30z" fill="${d}"/><path d="M26 44h48l-5 46H31z" fill="${c}"/><path d="M18 16h64v10H18z" fill="${c}"/><path d="M56 16l8-14" stroke="${c}" stroke-width="6" stroke-linecap="round"/>`,
  bread: (c,d) =>`<path d="M6 66c2-34 26-46 44-46s42 12 44 46c-10 8-18 2-22-6-12-8-32-8-44 0-4 8-12 14-22 6z" fill="${c}"/><path d="M34 26l6 28M66 26l-6 28M50 22v30" stroke="${d}" stroke-width="5" stroke-linecap="round"/>`,
  moon: (c) =>`<path d="M66 8a44 44 0 1 0 26 60A38 38 0 0 1 66 8z" fill="${c}"/>`,
  key: (c,d) =>`<g transform="rotate(-40 50 50)"><circle cx="24" cy="50" r="21" fill="${c}"/><circle cx="20" cy="50" r="8" fill="${d}"/><path d="M42 44h52v12h-8v12H76V56h-8v8h-8v-8H42z" fill="${c}"/></g>`,
  bag: (c,d) =>`<path d="M36 26V12h28v14" fill="none" stroke="${c}" stroke-width="8"/><rect x="10" y="26" width="80" height="62" rx="13" fill="${c}"/><path d="M28 26v62M72 26v62" stroke="${d}" stroke-width="6"/>`,
  bed: (c,d) =>`<path d="M6 20h10v66H6zM84 54h10v32H84z" fill="${d}"/><path d="M12 54h78v22H12z" fill="${c}"/><rect x="18" y="38" width="28" height="18" rx="8" fill="${d}"/><path d="M48 54c0-12 8-16 20-16s22 4 22 16z" fill="${c}"/>`,
  wave: (c) =>`<path d="M4 38c15-16 31-16 46 0s31 16 46 0M4 64c15-16 31-16 46 0s31 16 46 0" fill="none" stroke="${c}" stroke-width="11" stroke-linecap="round"/>`,
  ball: (c,d) =>`<circle cx="50" cy="50" r="45" fill="${c}"/><g fill="${d}"><circle cx="50" cy="50" r="7"/><circle cx="50" cy="21" r="6"/><circle cx="50" cy="79" r="6"/><circle cx="25" cy="35" r="6"/><circle cx="75" cy="35" r="6"/><circle cx="25" cy="65" r="6"/><circle cx="75" cy="65" r="6"/></g>`,
  paddle: (c,d) =>`<g transform="rotate(38 50 50)"><rect x="42" y="58" width="16" height="42" rx="7" fill="${d}"/><rect x="21" y="0" width="58" height="68" rx="25" fill="${c}"/><path d="M28 50h44" stroke="${d}" stroke-width="5"/></g>`,
  cupw: (c,d) =>`<path d="M26 10h48v26a24 24 0 0 1-48 0zM44 56h12v20H44z" fill="${c}"/><path d="M26 18H10c0 20 6 26 18 28M74 18h16c0 20-6 26-18 28" fill="none" stroke="${c}" stroke-width="7"/><rect x="28" y="76" width="44" height="14" rx="5" fill="${d}"/>`,
  court: (c,d) =>`<rect x="6" y="14" width="88" height="72" rx="6" fill="${c}"/><path d="M50 14v72M34 14v72M66 14v72M6 50h28M66 50h28" stroke="${d}" stroke-width="4"/>`,
  pill: (c,d) =>`<g transform="rotate(-42 50 50)"><rect x="2" y="30" width="96" height="40" rx="20" fill="${c}"/><path d="M50 30h28a20 20 0 0 1 0 40H50z" fill="${d}"/></g>`,
  cross: (c) =>`<path d="M36 8h28a5 5 0 0 1 5 5v18h18a5 5 0 0 1 5 5v28a5 5 0 0 1-5 5H69v18a5 5 0 0 1-5 5H36a5 5 0 0 1-5-5V69H13a5 5 0 0 1-5-5V36a5 5 0 0 1 5-5h18V13a5 5 0 0 1 5-5z" fill="${c}"/>`,
  leaf: (c,d) =>`<path d="M14 88C0 34 40 8 92 8c2 52-26 90-78 80z" fill="${c}"/><path d="M16 88L68 34" stroke="${d}" stroke-width="6" stroke-linecap="round"/>`,
  jar: (c,d) =>`<rect x="28" y="6" width="44" height="17" rx="5" fill="${d}"/><rect x="20" y="25" width="60" height="69" rx="13" fill="${c}"/><path d="M20 46h60v28H20z" fill="#fff"/><path d="M46 50h8v6h6v8h-6v6h-8v-6h-6v-8h6z" fill="${d}"/>`,
  mask: (c,d) =>`<path d="M16 32c20-4 24-10 34-10s14 6 34 10v30c-10 14-22 20-34 20S26 76 16 62z" fill="${c}"/><path d="M26 46h48M28 60h44" stroke="${d}" stroke-width="5"/><path d="M16 36C2 34 2 58 18 60M84 36c14-2 14 22-2 24" fill="none" stroke="${d}" stroke-width="5"/>`,
  egg: (c,d) =>`<path d="M50 6c20 0 36 34 36 54a36 34 0 0 1-72 0C14 40 30 6 50 6z" fill="${c}"/><path d="M34 32c-6 8-9 18-9 26" fill="none" stroke="${d}" stroke-width="7" stroke-linecap="round"/>`,
  milk: (c,d) =>`<path d="M24 34L38 12h34l8 22v58H24z" fill="${c}"/><path d="M38 4h34v12H38z" fill="${d}"/><path d="M24 54c18-12 36 12 56 0v24H24z" fill="${d}"/>`,
  bowl: (c,d) =>`<path d="M30 46c0-20 8-20 8-38M48 46c0-20 8-20 8-38M66 46c0-20 8-20 8-38" fill="none" stroke="${d}" stroke-width="6" stroke-linecap="round"/><path d="M6 46h88c0 26-16 42-30 42H36C22 88 6 72 6 46z" fill="${c}"/>`,
  can: (c,d) =>`<path d="M26 12h48l6 12v56l-6 12H26l-6-12V24z" fill="${c}"/><path d="M20 38h60v30H20z" fill="${d}"/><path d="M28 6h44v8H28z" fill="${d}"/>`,
  water: (c,d) =>`<rect x="39" y="2" width="22" height="13" rx="4" fill="${d}"/><path d="M40 17h20c0 12 14 14 14 28v42a9 9 0 0 1-9 9H35a9 9 0 0 1-9-9V45c0-14 14-16 14-28z" fill="${c}"/><path d="M26 50h48v22H26z" fill="${d}"/>`,
  basket: (c,d) =>`<path d="M24 42L40 10M76 42L60 10" stroke="${d}" stroke-width="7" stroke-linecap="round"/><path d="M4 40h92l-11 50H15z" fill="${c}"/><path d="M32 52l4 28M50 52v28M68 52l-4 28" stroke="${d}" stroke-width="6" stroke-linecap="round"/>`,
  ball8: (c, d) => `<circle cx="50" cy="50" r="45" fill="${c}"/><circle cx="50" cy="44" r="21" fill="${d}"/><text x="50" y="54" text-anchor="middle" font-size="28" font-weight="900" font-family="Arial,sans-serif" fill="${c}">8</text>`,
  rack: (c, d) => `<path d="M50 6L96 88H4z" fill="none" stroke="${d}" stroke-width="7" stroke-linejoin="round"/><g fill="${c}"><circle cx="50" cy="36" r="10"/><circle cx="39" cy="56" r="10"/><circle cx="61" cy="56" r="10"/><circle cx="28" cy="76" r="10"/><circle cx="50" cy="76" r="10"/><circle cx="72" cy="76" r="10"/></g>`,
  cue: (c, d) => `<g transform="rotate(45 50 50)"><path d="M46-6h8l4 112H42z" fill="${c}"/><path d="M45 58h10l3 48H42z" fill="${d}"/></g>`,
  shirt: (c, d) => `<path d="M34 10L6 28l12 22 12-6v48h40V44l12 6 12-22-28-18c-4 12-28 12-32 0z" fill="${c}"/><path d="M34 10c4 16 28 16 32 0" fill="none" stroke="${d}" stroke-width="6"/>`,
  dress: (c, d) => `<path d="M34 6v14l6 22-26 50h72L60 42l6-22V6h-8c-2 10-14 10-16 0z" fill="${c}"/><path d="M39 42h22" stroke="${d}" stroke-width="7"/>`,
  hanger: (c) => `<path d="M40 24a10 10 0 1 1 10 10v12L8 74a6 6 0 0 0 4 10h76a6 6 0 0 0 4-10L50 46" fill="none" stroke="${c}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`,
  shopbag: (c, d) => `<path d="M14 32h72l6 60H8z" fill="${c}"/><path d="M34 46V26a16 16 0 0 1 32 0v20" fill="none" stroke="${d}" stroke-width="7" stroke-linecap="round"/>`,
  gift: (c, d) => `<rect x="12" y="44" width="76" height="48" rx="6" fill="${c}"/><rect x="6" y="28" width="88" height="20" rx="5" fill="${c}"/><path d="M50 28v64M6 48h88" stroke="${d}" stroke-width="7"/><path d="M50 28C30 28 24 8 36 8s14 20 14 20 2-20 14-20 6 20-14 20z" fill="none" stroke="${c}" stroke-width="7"/>`,
  tag: (c, d) => `<path d="M8 12h40l46 46-36 36L8 50z" fill="${c}" stroke="${c}" stroke-width="6" stroke-linejoin="round"/><circle cx="28" cy="31" r="8" fill="${d}"/>`,
  clock: (c, d) => `<circle cx="50" cy="50" r="45" fill="${c}"/><path d="M50 24v28l18 12" fill="none" stroke="${d}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`,
  bell: (c, d) => `<path d="M8 74a42 42 0 0 1 84 0z" fill="${c}"/><rect x="2" y="76" width="96" height="14" rx="7" fill="${d}"/><path d="M50 32v-12M40 18h20" stroke="${c}" stroke-width="8" stroke-linecap="round"/>`,
  soccer: (c, d) => `<circle cx="50" cy="50" r="45" fill="${c}"/><path d="M50 32l17 12-6 20H39l-6-20zM50 5v27M93 38L67 44M76 86L61 64M24 86l15-22M7 38l26 6" fill="${d}" stroke="${d}" stroke-width="5" stroke-linejoin="round"/>`,
  racket: (c, d) => `<g transform="rotate(38 50 50)"><rect x="45" y="60" width="10" height="44" rx="5" fill="${d}"/><ellipse cx="50" cy="30" rx="27" ry="34" fill="#fff" fill-opacity=".35" stroke="${c}" stroke-width="8"/><path d="M36 6v48M50 0v60M64 6v48M26 18h48M24 32h52M28 46h44" stroke="${c}" stroke-width="2.5"/></g>`,
} satisfies Record<string, (c: string, d: string) => string>

export type Glyph = keyof typeof GLYPHS

const draw = (n: Glyph, c: string, d: string) => (GLYPHS[n] as (c: string, d: string) => string)(c, d)

/** One glyph centred on x, y; blur needs a filter named "recap-blur" in the same SVG */
export const g = (n: Glyph, c: string, d: string, x: number, y: number, size: number, rot = 0, opacity = 1, blur = false) =>
  `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${size / 100}) translate(-50 -50)" opacity="${opacity}"${blur ? ' filter="url(#recap-blur)"' : ''}>${draw(n, c, d)}</g>`

export const glyphSvg = (n: Glyph, c: string, d: string) =>
  `<svg viewBox="-4 -4 108 108" aria-hidden="true">${draw(n, c, d)}</svg>`

/** x, y, size, rotation of the motifs around the edge of a slide */
const SPOTS = [[40,760,330,-14],[1540,810,400,18],[1500,130,230,24],[90,215,150,-20],[790,880,190,10],[760,70,120,-12],[1290,40,110,14],[640,770,90,30],[1585,450,130,-18],[700,330,64,16]];
export type Tone = 'vivid' | 'light' | 'sunny'

/** Slide background: rings and the motifs of the trade. `k` shifts the motifs from slide to slide. */
export function pattern(t: RecapLook, tone: Tone, k: number) {
  const vivid = tone === 'vivid'
  const colors = vivid ? ['#fff', t.hi, t.pk] : [t.hi, t.pk, t.so]
  const rings = [250, 390, 530, 670, 810, 950].map((r) => `<circle cx="1130" cy="450" r="${r}"/>`).join('')
  const spots = SPOTS.map(([x, y, s, r], i) =>
    g(t.motifs[(i + k) % t.motifs.length], colors[(i + k) % 3], vivid ? t.v : '#fff', x, y, s, r,
      i < 2 ? (vivid ? 0.34 : 0.6) : (vivid ? 0.85 : 0.95), i < 2 || i === 4)).join('')
  return `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><filter id="recap-blur"><feGaussianBlur stdDeviation="5"/></filter></defs><g fill="none" stroke="${vivid ? '#fff' : t.v}" stroke-width="3" opacity="${vivid ? 0.2 : 0.1}">${rings}</g>${spots}</svg>`
}

/** The ONI awning: scallops cast a shadow and keep a thin outline, so they never blend into the wall */
export function awning(t: RecapLook, x0: number, y: number, w: number, h: number, n = 5) {
 const W=w/n,I=Array.from({length:n},(_,i)=>i),lip=(i: number)=>`M${x0+i*W} ${y+h}h${W}v10a${W/2} ${W/2} 0 0 1-${W} 0z`,all=I.map(lip).join('');
 // Như logo: bóng đổ theo nếp rèm lên tường, vành rèm đậm hơn mặt mái, viền mảnh
 return `<path d="${all}" transform="translate(0 15)" fill="${t.ink}" opacity=".13"/><path d="${all}" transform="translate(0 7)" fill="${t.ink}" opacity=".2"/>${I.map(i=>{const x=x0+i*W,a=x0+w*.1+i*(w*.8/n),c=i%2==0;return `<path d="M${a} ${y}h${w*.8/n}L${x+W} ${y+h}H${x}z" fill="${c?'#fff':t.v}"/><path d="${lip(i)}" fill="${c?'#e6eaef':t.v}"/>${c?'':`<path d="${lip(i)}" fill="#000" opacity=".16"/>`}<path d="${lip(i)}" fill="none" stroke="${t.ink}" stroke-opacity=".22" stroke-width="2"/>`}).join('')}`
}

const pot=(x: number)=>`<g transform="translate(${x} 0)"><path d="M-36 556l10-62h52l10 62z" fill="#ff8a5c"/><path d="M0 494c-50-20-46-74-34-96 26 18 38 52 34 96zm0 0c44-18 50-60 42-88-28 14-44 46-42 88z" fill="#2fb36f"/><path d="M0 494c-16-50-8-96 4-118 16 28 16 76-4 118z" fill="#5fd695"/></g>`;
const conf=(t: RecapLook)=>Array.from({length:34},(_,i)=>{const x=(i*137+30)%790,y=(i*71+10)%300;return `<rect x="${x}" y="${y}" width="${16+i%3*6}" height="11" rx="3" transform="rotate(${i*37} ${x} ${y})" fill="${[t.hi,'#fff',t.pk,'#ff5d73','#35c3ff'][i%5]}"/>`}).join('');

/** What stands in the shop window */
function windowItems(t: RecapLook) {
  switch (t.theme) {
    case 'fnb': return g('cup', t.v, '#fff', 300, 434, 82) + g('bread', '#ffb84a', '#fff', 390, 446, 66) + g('glass', '#9b5a2e', '#fff', 236, 436, 78)
    case 'pharmacy': return [t.v, '#ff8fa3', t.hi, '#58b7ff'].map((c, i) => g('jar', c, t.ink, 242 + i * 52, 444, 62)).join('')
    case 'grocery': return g('milk', '#58b7ff', '#fff', 240, 436, 76) + g('bowl', t.v, '#fff', 305, 446, 62) + g('can', '#37c98b', '#fff', 360, 440, 66) + g('water', '#35c3ff', '#fff', 404, 438, 74)
    case 'billiards': return g('rack', t.v, t.ink, 262, 436, 78) + g('ball8', t.ink, '#fff', 340, 448, 54) + g('ball8', '#ff5d4d', '#fff', 396, 448, 54)
    case 'fashion': return g('shirt', t.v, '#fff', 252, 434, 80) + g('dress', '#ff9d2e', '#fff', 322, 432, 84) + g('shopbag', t.v2, '#fff', 390, 442, 68)
    case 'service': return g('bell', t.v, t.ink, 260, 444, 68) + g('clock', t.hi, t.ink, 330, 444, 62) + g('flower', '#ff8fa3', '#fff', 396, 444, 62)
    default: return g('gift', t.v, '#fff', 254, 440, 74) + g('shopbag', t.hi, t.ink, 326, 442, 68) + g('gift', '#37c98b', '#fff', 394, 446, 62)
  }
}

/** Shop front (or hotel, or court) in the colours of the trade */
export function illustration(t: RecapLook, o: { disc?: string; confetti?: boolean } = {}) {
 const back=o.disc?`<circle cx="400" cy="310" r="285" fill="${o.disc}"/>`:'',sh=`<ellipse cx="400" cy="558" rx="350" ry="22" fill="#000" opacity=".12"/>`;let b=''
 if(t.art==='hotel'){b=`<path d="M210 130h380v428H210z" fill="#fff"/><path d="M500 130h90v428h-90z" fill="#000" opacity=".05"/><rect x="290" y="62" width="220" height="68" rx="14" fill="${t.v}"/>${g('star',t.hi,'',345,96,34)}${g('moon','#fff','',400,96,42)}${g('star',t.hi,'',455,96,34)}${[0,1].map(r=>[0,1,2].map(c=>`<rect x="${242+c*112}" y="${160+r*104}" width="92" height="78" rx="8" fill="${(r+c)%2?t.hi:'#bfe3ff'}"/><path d="M${242+c*112} ${160+r*104}h30c0 40-10 60-30 70z" fill="#fff" opacity=".75"/><path d="M${236+c*112} ${240+r*104}h104v8H${236+c*112}z" fill="${t.v}"/>`).join('')).join('')}<path d="M346 440h108v118H346z" fill="${t.v}"/><path d="M356 450h40v108h-40zM404 450h40v108h-40z" fill="#d9f0ff"/><path d="M308 388h184l26 42H282z" fill="${t.hi}"/><path d="M282 430h236v12H282z" fill="${t.pk}"/><g transform="translate(655 510)">${g('bag',t.pk,'#fff',0,0,96)}</g>${pot(150)}`}
 else if(t.art==='court'){b=`<path d="M190 250h420l150 306H40z" fill="#36b4ff"/><path d="M238 272h324l112 262H126z" fill="${t.v}"/><path d="M238 272h324l112 262H126zM400 272v262M190 382h420M157 462h486" fill="none" stroke="#fff" stroke-width="7"/><path d="M118 330h564v64H118z" fill="#fff" opacity=".5"/><path d="M118 322h564v12H118z" fill="#fff"/>${Array.from({length:19},(_,i)=>`<path d="M${146+i*28} 334v60" stroke="#fff" stroke-width="3"/>`).join('')}<path d="M118 350h564M118 372h564" stroke="#fff" stroke-width="3"/><path d="M108 306h12v112h-12zM680 306h12v112h-12z" fill="${t.ink}"/>${t.theme==='pickleball'?g('paddle','#ff7a59','#fff',215,175,250,-10)+g('paddle',t.hi,'#fff',600,185,250,-66)+g('ball','#f4ff4a','#7aa800',405,120,104):g('racket','#ff7a59',t.ink,205,175,240,-10)+g('cupw',t.hi,'#ff9d2e',600,180,190,8)+g('soccer','#fff',t.ink,405,120,124)}<path d="M300 190c20-40 40-52 60-58" fill="none" stroke="#fff" stroke-width="7" stroke-dasharray="4 16" stroke-linecap="round"/>`}
 else{const win=windowItems(t);
  b=`<path d="M180 270h440v288H180z" fill="#fff"/><path d="M206 352h224v124H206z" fill="#d9f2ff"/><path d="M206 352h84l-62 124h-22z" fill="#fff" opacity=".7"/>${win}<path d="M194 476h248v16H194z" fill="${t.v}"/><path d="M468 352h112v206H468z" fill="${t.v}"/><path d="M482 368h84v110h-84z" fill="#d9f2ff"/><circle cx="560" cy="506" r="6" fill="#fff"/><rect x="489" y="398" width="70" height="28" rx="6" fill="#fff"/><text x="524" y="418" text-anchor="middle" font-size="15" font-weight="800" fill="${t.ink}">Mở cửa</text>${awning(t,150,150,500,120)}`;
  b+=t.art==='pharmacy'?`<circle cx="400" cy="112" r="54" fill="#fff"/>${g('cross','#1fbf75','',400,112,66)}${pot(130)}${g('leaf','#5fd695','#fff',690,500,110)}`:t.art==='grocery'?`<path d="M40 500h132v58H40zM640 500h128v58H640z" fill="#c98a4b"/><path d="M40 520h132M40 540h132M640 520h128M640 540h128" stroke="#fff" stroke-width="4" opacity=".6"/>${[0,1,2,3].map(i=>`<circle cx="${58+i*32}" cy="488" r="19" fill="${i%2?'#ff9d2e':'#ff5d4d'}"/><circle cx="${658+i*31}" cy="488" r="19" fill="${i%2?'#ffd23f':'#58c95f'}"/>`).join('')}`:`${pot(130)}<ellipse cx="692" cy="470" rx="58" ry="12" fill="#fff"/><path d="M688 480h8v70h-8z" fill="#fff"/><path d="M662 552h60" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M674 440h32l-5 26h-22z" fill="${t.hi}"/>`}
 return `<svg viewBox="0 0 800 600" role="img" aria-label="Minh họa">${back}${o.confetti?conf(t):''}${sh}${b}</svg>`
}

// ── Line icons of the share picture, 48×48 ──
const BAG='<path d="M17 5h14l-4 9h-6zM20 14C12 20 6 28 6 36c0 5 3 7 8 7h20c5 0 8-2 8-7 0-8-6-16-14-22"/>',DOL=(y: number)=>`<path d="M29 ${y-5}c-1-2-3-3-5-3-3 0-5 1.5-5 4s2 3.5 5 4 5 1.5 5 4-2 4-5 4-4-1-5-3M24 ${y-11}v3M24 ${y+8}v3"/>`;
const LINE_ICONS = {rev:['#2563eb','<circle cx="24" cy="24" r="20"/>'+DOL(24)],gp:['#16a34a',BAG+`<g transform="translate(5.5 11) scale(.77)">${DOL(24)}</g>`],buy:['#e11d2e',BAG],
 box:['#f08a12','<path d="M24 4l18 9v22l-18 9-18-9V13zM6 13l18 9 18-9M24 22v22M31 30l6-3"/>'],moon:['#f08a12','<path d="M30 6a19 19 0 1 0 12 25A16 16 0 0 1 30 6z"/>'],clock:['#f08a12','<circle cx="24" cy="24" r="20"/><path d="M24 12v13l8 5"/>'],
 rec:['#d6249f','<circle cx="24" cy="18" r="14"/><circle cx="24" cy="18" r="5"/><path d="M15 29l-5 14 7-2 4 5 3-13 3 13 4-5 7 2-5-14"/>'],best:['#eab308','<path d="M24 5l6 12 13 2-9.5 9 2.3 13L24 35l-11.8 6 2.3-13L5 19l13-2z"/>'],ret:['#0d9488','<path d="M24 42C10 32 5 25 5 17a10 10 0 0 1 19-4 10 10 0 0 1 19 4c0 8-5 15-19 25z"/>']}
export type LineIcon = keyof typeof LINE_ICONS

export const lineIcon = (k: LineIcon, x = 0, y = 0, size = 48) =>
  `<g transform="translate(${x} ${y}) scale(${size / 48})" fill="none" stroke="${LINE_ICONS[k][0]}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS[k][1]}</g>`
