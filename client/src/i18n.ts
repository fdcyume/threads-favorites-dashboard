// Simplified -> Traditional Chinese conversion for the page's own
// (system) UI text only. The character map and phrase overrides were
// generated with OpenCC (cn -> tw) from the exact UI strings this app
// renders, so conversion matches those strings word for word. Stored
// data (post text, comments, author names, category/tag names, notes,
// AI summaries) is NEVER converted: the DOM walker in App skips every
// subtree marked with a data-orig attribute.

export type Script = "simp" | "trad";

const CHAR_MAP: Record<string, string> = {"气":"氣","纯":"純","图":"圖","视":"視","频":"頻","点":"點","赞":"贊","万":"萬","导":"導","时":"時","间":"間","当":"當","筛":"篩","选":"選","条":"條","数":"數","没":"沒","发":"發","类":"類","标":"標","签":"籤","话":"話","题":"題","评":"評","论":"論","总":"總","状":"狀","态":"態","见":"見","来":"來","别":"別","关":"關","无":"無","内":"內","贴":"貼","顶":"頂","备":"備","录":"錄","还":"還","丝":"絲","该":"該","账":"賬","号":"號","户":"戶","复":"復","败":"敗","请":"請","试":"試","删":"刪","启":"啟","动":"動","议":"議","应":"應","归":"歸","档":"檔","里":"裡","仅":"僅","为":"為","进":"進","载":"載","暂":"暫","读":"讀","据":"據","过":"過","计":"計","与":"與","栏":"欄","设":"設","确":"確","认":"認","会":"會","这":"這","并":"並","们":"們","后":"後","给":"給","吗":"嗎","显":"顯","随":"隨","处":"處","闭":"閉","弹":"彈","开":"開","个":"個","头":"頭","经":"經","记":"記","台":"臺","输":"輸","资":"資","昵":"暱","称":"稱","变":"變","旧":"舊","对":"對","检":"檢","顺":"順","现":"現","写":"寫","夹":"夾","于":"於","择":"擇","编":"編","辑":"輯","简":"簡","历":"歷","么":"麼","结":"結","准":"準","断":"斷","务":"務","帮":"幫","从":"從","优":"優","约":"約","钟":"鍾","离":"離","换":"換","彻":"徹","隐":"隱","则":"則","页":"頁","决":"決","几":"幾","钮":"鈕","单":"單","边":"邊","场":"場","着":"著","错":"錯","预":"預","长":"長","报":"報","统":"統","骤":"驟","调":"調","参":"參","汇":"匯","适":"適","讲":"講","达":"達","种":"種","说":"說","实":"實","网":"網","络":"絡","误":"誤","划":"劃","线":"線","链":"鏈","刚":"剛","运":"運","连":"連","余":"餘","学":"學","习":"習","干":"幹","货":"貨","职":"職","灵":"靈","兴":"興","爱":"愛","维":"維","护":"護","测":"測","规":"規","补":"補","组":"組","继":"繼","续":"續","带":"帶","远":"遠","际":"際","两":"兩","样":"樣"};

const PHRASES: [string, string][] = [["备注","備註"],["发布","發佈"],["分布","分佈"],["复制","複製"],["分钟","分鐘"],["干货","乾貨"]];

export function toTraditional(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [simp, trad] of PHRASES) {
    if (out.includes(simp)) out = out.split(simp).join(trad);
  }
  let changed = false;
  let res = "";
  for (const ch of out) {
    const t = CHAR_MAP[ch];
    if (t) { res += t; changed = true; } else { res += ch; }
  }
  return changed ? res : out;
}

// Reversibility: convertTree mutates DOM text in place, and React
// never re-renders text it believes is unchanged — so switching back
// to Simplified used to leave the Traditional text on screen until a
// full page refresh. To make the switch instant both ways, the
// original (Simplified) value of every converted text node and
// placeholder is remembered here before its first conversion, and
// restoreTree writes those originals back. WeakMaps keyed by the DOM
// nodes themselves, so removed nodes take their entries with them.
const originalText = new WeakMap<Text, string>();
const originalPlaceholder = new WeakMap<Element, string>();

function systemTextWalker(root: HTMLElement): TreeWalker {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      let el = node.parentElement;
      while (el && el !== root.parentElement) {
        if (el.hasAttribute("data-orig")) return NodeFilter.FILTER_REJECT;
        const tag = el.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "INPUT") {
          return NodeFilter.FILTER_REJECT;
        }
        el = el.parentElement;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
}

function collectTextNodes(root: HTMLElement): Text[] {
  const walker = systemTextWalker(root);
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) nodes.push(n as Text);
  return nodes;
}

// Converts every rendered text node under root, plus input/textarea
// placeholder attributes (system text the user reads but never typed).
// Subtrees carrying data-orig hold stored/user data and are skipped
// whole. Only assigns when the converted value differs, so repeated
// passes over already-converted text are no-ops.
export function convertTree(root: HTMLElement): void {
  for (const t of collectTextNodes(root)) {
    const v = t.nodeValue;
    if (v && /[\u4e00-\u9fff]/.test(v)) {
      // Remember the Simplified original before converting. If React
      // has since rewritten this node with fresh Simplified text (the
      // current value is neither the stored original nor its
      // conversion), that fresh value becomes the new original.
      const stored = originalText.get(t);
      if (stored === undefined || (v !== stored && v !== toTraditional(stored))) {
        originalText.set(t, v);
      }
      const c = toTraditional(v);
      if (c !== v) t.nodeValue = c;
    }
  }
  root.querySelectorAll("input[placeholder], textarea[placeholder]").forEach((el) => {
    if (el.closest("[data-orig]")) return;
    const ph = el.getAttribute("placeholder");
    if (ph && /[\u4e00-\u9fff]/.test(ph)) {
      const stored = originalPlaceholder.get(el);
      if (stored === undefined || (ph !== stored && ph !== toTraditional(stored))) {
        originalPlaceholder.set(el, ph);
      }
      const c = toTraditional(ph);
      if (c !== ph) el.setAttribute("placeholder", c);
    }
  });
}

// Writes the remembered Simplified originals back over text that
// convertTree converted, so switching back to Simplified takes effect
// immediately, with no page refresh. Nodes that were never converted
// (or were rendered fresh in Simplified) have no entry and are left
// exactly as they are.
export function restoreTree(root: HTMLElement): void {
  for (const t of collectTextNodes(root)) {
    const orig = originalText.get(t);
    if (orig !== undefined && t.nodeValue !== orig) t.nodeValue = orig;
  }
  root.querySelectorAll("input[placeholder], textarea[placeholder]").forEach((el) => {
    if (el.closest("[data-orig]")) return;
    const orig = originalPlaceholder.get(el);
    if (orig !== undefined && el.getAttribute("placeholder") !== orig) {
      el.setAttribute("placeholder", orig);
    }
  });
}
