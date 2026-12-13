// Native diagram starters. The editor, gallery, text reader and PPTX all consume
// these elements; no raster slides or independent preview drawing is used.
import { textStyle } from "./model.mjs";
const ink = "#172b4d",
  muted = "#62738a",
  light = "#eef2f7";
// Fixed wording of the sample slides outside the per-slide data (footer, comparison headings, budget unit).
function chromeCopy(locale) {
  const text = (ko, en) => (locale === "ko" ? ko : en);
  return {
    footerNote: text("고쳐 쓰는 발표 예시", "An example to adapt"),
    asIs: text("AS-IS  ·  현재의 병목", "AS-IS  ·  Today's bottleneck"),
    toBe: text("TO-BE  ·  바꾸는 경험", "TO-BE  ·  The new experience"),
    unitOrders: text("가상 주문  ·  단위: 원", "Sample orders  ·  Unit: USD"),
    unitBudget: text(
      "가상 사업비  ·  단위: 만원",
      "Sample budget  ·  Unit: USD",
    ),
  };
}
function builder(t, name, index, spec, chrome) {
  const elements = [];
  const add = (id, type, x, y, w, h, extra = {}, style = {}) => {
    const e = {
      id,
      type,
      content: "",
      bounds: { x, y, w, h },
      rotation: 0,
      zOrder: elements.length + 1,
      style,
      ...extra,
    };
    elements.push(e);
    return e;
  };
  const textBox = (id, content, x, y, w, h, size = 22, style = {}, parentId) =>
    add(
      id,
      "text",
      x,
      y,
      w,
      h,
      { content, ...(parentId ? { parentId } : {}) },
      { ...textStyle, fontSize: size, ...style },
    );
  const shape = (id, x, y, w, h, fill = t.color, extra = {}) =>
    add(id, "shape", x, y, w, h, extra, { fill, stroke: "none", radius: 8 });
  const node = (id, title, detail, x, y, w = 240, h = 104, dark = false) => {
    add(id, "group", x, y, w, h);
    shape(id + "-box", x, y, w, h, dark ? t.color : light, { parentId: id });
    textBox(
      id + "-label",
      title,
      x + 16,
      y + 12,
      w - 32,
      38,
      24,
      { fontWeight: 700, color: dark ? "#ffffff" : ink },
      id,
    );
    if (detail)
      textBox(
        id + "-detail",
        detail,
        x + 16,
        y + 54,
        w - 32,
        h - 60,
        19,
        { color: dark ? "#ffffff" : muted },
        id,
      );
    return id;
  };
  const arrow = (id, from, to, x, y, w, h = 0, rotation = 0) =>
    add(
      id,
      "connector",
      x,
      y,
      w,
      h,
      { from, to, rotation },
      { stroke: t.color, strokeWidth: 3 },
    );
  const table = (id, rows, y = 174, h = 254) =>
    add(
      id,
      "table",
      48,
      y,
      864,
      h,
      { rows },
      {
        ...textStyle,
        fontSize: 20,
        fill: "#ffffff",
        stroke: "#cbd5e1",
        strokeWidth: 1,
      },
    );
  textBox("title", spec.title, 48, 32, 864, 56, 36, {
    fontWeight: 700,
    color: ink,
  });
  textBox("body", spec.note, 48, 98, 864, 32, 20, { color: muted });
  shape("accent", 48, 18, 56, 5, t.color, { decorative: true });
  textBox(
    "footer",
    `${String(index + 1).padStart(2, "0")}  /  ${name}  ·  ${chrome.footerNote}`,
    48,
    504,
    864,
    23,
    14,
    { color: muted, align: "right" },
  );
  const a = spec.items;
  switch (spec.kind) {
    case "cover": {
      Object.assign(elements.find((e) => e.id === "title").bounds, {
        x: 48,
        y: 100,
        w: 600,
        h: 128,
      });
      elements.find((e) => e.id === "title").style.fontSize = 46;
      Object.assign(elements.find((e) => e.id === "body").bounds, {
        x: 48,
        y: 240,
        w: 585,
        h: 70,
      });
      elements.find((e) => e.id === "body").style.fontSize = 24;
      textBox("category", t.name, 48, 54, 600, 32, 20, {
        color: t.color,
        fontWeight: 700,
      });
      a.forEach((v, i) =>
        node("pillar" + i, v[0], v[1], 680, 90 + i * 126, 232, 106, i === 0),
      );
      shape("promise-bg", 48, 377, 574, 70, t.color);
      textBox(
        "promise",
        spec.promise,
        68,
        392,
        534,
        42,
        25,
        { fontWeight: 700, color: "#ffffff" },
        "promise-bg",
      );
      break;
    }
    case "compare": {
      textBox("before", chrome.asIs, 48, 155, 378, 34, 24, {
        fontWeight: 700,
        color: muted,
      });
      textBox("after", chrome.toBe, 534, 155, 378, 34, 24, {
        fontWeight: 700,
        color: t.color,
      });
      a.forEach((v, i) => {
        const y = 210 + i * 84;
        node("before" + i, v[0], "", 48, y, 378, 64);
        node("after" + i, v[1], "", 534, y, 378, 64, true);
        arrow("change" + i, "before" + i, "after" + i, 445, y + 32, 70);
      });
      break;
    }
    case "flow": {
      const w = (864 - (a.length - 1) * 34) / a.length;
      a.forEach((v, i) => {
        const x = 48 + i * (w + 34);
        node("step" + i, v[0], v[1], x, 238, w, 130, i === a.length - 1);
        textBox("num" + i, String(i + 1).padStart(2, "0"), x, 170, w, 47, 34, {
          fontWeight: 700,
          color: t.color,
        });
        if (i) arrow("flow" + i, "step" + (i - 1), "step" + i, x - 27, 303, 20);
      });
      textBox("outcome", spec.outcome, 48, 410, 864, 46, 24, {
        color: t.color,
        fontWeight: 700,
        align: "center",
      });
      break;
    }
    case "kpi": {
      spec.metrics.forEach((v, i) => {
        textBox("metric" + i, v[0], 48 + i * 294, 153, 260, 53, 36, {
          color: t.color,
          fontWeight: 700,
        });
        textBox("metric-label" + i, v[1], 48 + i * 294, 211, 260, 34, 20, {
          color: muted,
        });
      });
      table("target-table", a, 279, 184);
      break;
    }
    case "table":
      table("comparison", a, 174, 286);
      break;
    case "segments": {
      a.forEach((v, i) => {
        const x = 48 + i * 294;
        node("segment" + i, v[0], v[1], x, 175, 276, 140, i === 0);
        textBox("channel" + i, v[2], x, 340, 276, 100, 23, {
          color: t.color,
          fontWeight: 700,
        });
      });
      break;
    }
    case "business": {
      node("customer", a[0][0], a[0][1], 48, 186, 238, 118);
      node("service", a[1][0], a[1][1], 361, 186, 238, 118, true);
      node("partner", a[2][0], a[2][1], 674, 186, 238, 118);
      arrow("payment", "customer", "service", 295, 226, 55);
      textBox("payment-label", spec.labels[0], 262, 160, 126, 54, 18, {
        color: t.color,
        align: "center",
      });
      arrow("delivery", "service", "partner", 609, 262, 55);
      textBox("delivery-label", spec.labels[1], 579, 316, 126, 54, 18, {
        color: t.color,
        align: "center",
      });
      arrow("benefit", "service", "customer", 295, 280, 55, 0, 180);
      textBox("benefit-label", spec.labels[2], 262, 316, 126, 54, 18, {
        color: muted,
        align: "center",
      });
      textBox("economics", spec.outcome, 48, 408, 864, 54, 26, {
        color: t.color,
        fontWeight: 700,
        align: "center",
      });
      break;
    }
    case "team": {
      node("lead", spec.lead[0], spec.lead[1], 330, 154, 300, 84, true);
      a.forEach((v, i) => {
        const x = 48 + i * 294;
        node("role" + i, v[0], v[1], x, 314, 276, 136);
        // Branch lines and downward arrows connect the lead to each role.
        add(
          "branch" + i,
          "line",
          Math.min(x + 138, 480),
          272,
          Math.abs(480 - x - 138),
          0,
          {},
          { stroke: t.color, strokeWidth: 2 },
        );
        arrow("ownership" + i, "lead", "role" + i, x + 138, 272, 0, 34);
      });
      add(
        "stem",
        "line",
        480,
        238,
        0,
        34,
        {},
        { stroke: t.color, strokeWidth: 2 },
      );
      break;
    }
    case "roadmap": {
      a.forEach((v, i) => {
        const x = 48 + i * 294;
        textBox("phase" + i, v[0], x, 164, 276, 43, 28, {
          color: t.color,
          fontWeight: 700,
        });
        node("stage" + i, v[1], v[2], x, 230, 276, 136, i === 2);
        textBox("gate" + i, v[3], x, 391, 276, 60, 21, { color: muted });
        if (i)
          arrow("next" + i, "stage" + (i - 1), "stage" + i, x - 16, 298, 10);
      });
      break;
    }
    case "gantt": {
      const start = 265,
        cw = (912 - start) / spec.periods.length;
      spec.periods.forEach((p, i) =>
        textBox("period" + i, p, start + i * cw, 165, cw, 32, 20, {
          fontWeight: 700,
          align: "center",
          color: t.color,
        }),
      );
      a.forEach((v, i) => {
        const y = 222 + i * 60;
        textBox("task" + i, v[0], 48, y, 205, 40, 22, { fontWeight: 600 });
        spec.periods.forEach((_, j) =>
          add(
            `grid${i}-${j}`,
            "line",
            start + j * cw,
            y - 4,
            0,
            49,
            {},
            { stroke: "#d9e1ec", strokeWidth: 1 },
          ),
        );
        shape(
          "bar" + i,
          start + v[1] * cw + 6,
          y,
          v[2] * cw - 12,
          40,
          i % 2 ? t.color : "#64748b",
        );
        textBox(
          "deliverable" + i,
          v[3],
          start + v[1] * cw + 6,
          y + 6,
          v[2] * cw - 12,
          30,
          18,
          { color: "#ffffff", align: "center" },
          "bar" + i,
        );
      });
      break;
    }
    case "budget": {
      textBox("total", spec.total, 48, 159, 400, 70, 42, {
        color: t.color,
        fontWeight: 700,
      });
      textBox(
        "unit",
        t.id === "local" ? chrome.unitOrders : chrome.unitBudget,
        48,
        232,
        400,
        34,
        20,
        { color: muted },
      );
      a.forEach((v, i) => {
        const y = 166 + i * 72;
        textBox("cost" + i, v[0], 458, y, 155, 34, 21, { fontWeight: 600 });
        shape(
          "cost-bar" + i,
          615,
          y + 3,
          v[1] * 2.1,
          25,
          i % 2 ? "#8ea2b9" : t.color,
        );
        textBox("amount" + i, v[2], 832, y, 80, 34, 20, {
          align: "right",
          color: t.color,
        });
      });
      textBox("basis", spec.outcome, 48, 392, 370, 94, 22, { color: muted });
      break;
    }
    case "architecture": {
      a.forEach((row, i) => {
        const y = 164 + i * 100;
        add("layer-group" + i, "group", 216, y, 696, 70);
        textBox("layer" + i, row[0], 48, y + 18, 150, 40, 22, {
          fontWeight: 700,
          color: t.color,
        });
        const cols = row.slice(1),
          w = (696 - (cols.length - 1) * 24) / cols.length;
        cols.forEach((v, j) => {
          node(
            `component${i}-${j}`,
            v,
            "",
            216 + j * (w + 24),
            y,
            w,
            70,
            i === 1,
          );
          elements.find((e) => e.id === `component${i}-${j}`).parentId =
            "layer-group" + i;
        });
        if (i < 2)
          arrow(
            "layer-flow" + i,
            "layer-group" + (i + 1),
            "layer-group" + i,
            555,
            y + 73,
            0,
            22,
            180,
          );
      });
      break;
    }
    case "packages": {
      a.forEach((v, i) => {
        const x = 48 + i * 294;
        textBox("wp" + i, `WP ${i + 1}`, x, 155, 276, 45, 30, {
          fontWeight: 700,
          color: t.color,
        });
        node("package" + i, v[0], v[1], x, 219, 276, 145, i === 1);
        textBox("output" + i, v[2], x, 393, 276, 68, 22, {
          fontWeight: 700,
          color: t.color,
        });
      });
      break;
    }
    case "resources": {
      node("hub", spec.hub[0], spec.hub[1], 350, 281, 260, 110, true);
      node("source0", a[0][0], a[0][1], 48, 175, 250, 104);
      node("source1", a[1][0], a[1][1], 662, 175, 250, 104);
      node("source2", a[2][0], a[2][1], 48, 358, 250, 104);
      node("source3", a[3][0], a[3][1], 662, 358, 250, 104);
      arrow("link0", "source0", "hub", 306, 265, 36, 48);
      arrow("link1", "hub", "source1", 618, 227, 36, 86, -134.571175292);
      arrow("link2", "source2", "hub", 306, 380, 36, 0);
      arrow("link3", "hub", "source3", 618, 380, 36, 0);
      break;
    }
    case "effects": {
      a.forEach((v, i) => {
        const x = 48 + i * 294;
        textBox("effect-num" + i, v[0], x, 173, 276, 67, 44, {
          fontWeight: 700,
          color: t.color,
        });
        textBox("effect-title" + i, v[1], x, 261, 276, 43, 26, {
          fontWeight: 700,
        });
        textBox("effect-proof" + i, v[2], x, 323, 276, 93, 22, {
          color: muted,
        });
        shape("effect-rule" + i, x, 444, 276, 4, t.color, { decorative: true });
      });
      break;
    }
    case "ask": {
      textBox("ask-title", spec.headline, 48, 162, 864, 66, 34, {
        fontWeight: 700,
        color: t.color,
      });
      a.forEach((v, i) =>
        node("ask" + i, v[0], v[1], 48 + i * 294, 272, 276, 139, i === 0),
      );
      textBox("decision", spec.outcome, 48, 438, 864, 35, 22, {
        align: "center",
        color: muted,
      });
      break;
    }
  }
  return {
    id: `s${index + 1}`,
    revision: 1,
    name: t.order[index],
    background: t.background,
    elements,
  };
}
// Short node copy is deliberate: hierarchy, direction, evidence and outputs
// carry the message. All figures are fictional targets, never user results.
// Short node copy is deliberate: hierarchy, direction, evidence and outputs
// carry the message. All figures are fictional targets, never user results.
// Every sentence is a ko/en pair chosen by the explicit `locale` argument (ko or en, default en):
// the slide structure is shared, so the two languages cannot drift apart.
export function visualSamples(locale = "en") {
  const text = (ko, en) => (locale === "ko" ? ko : en);
  return {
    tech: {
      name: text("말벗 · 가상 예시", "Daily Hello · Sample"),
      customer: text(
        "멀리 사는 부모님의 안부를 챙기는 가족",
        "Families checking on parents who live far away",
      ),
      description: text(
        "AI 안부 전화와 가족 요약을 연결하는 서비스",
        "A service linking AI check-in calls with family summaries",
      ),
      slides: [
        {
          kind: "cover",
          title: text(
            "말벗, 매일 이어지는 안부",
            "Daily Hello:\na check-in every day",
          ),
          note: text(
            "전화 한 통을 가족의 안심으로\n어르신과 가족을 잇는 안부 서비스",
            "One phone call, a family's peace of mind\nA check-in service for elders and families",
          ),
          promise: text(
            "익숙한 전화로 시작하는 디지털 돌봄",
            "Digital care that starts with a call",
          ),
          items: [
            [
              text("어르신", "Elders"),
              text("앱 없이 전화로 대화", "No app, just calls"),
            ],
            [
              text("가족", "Family"),
              text("안부 요약 확인", "Check the summary"),
            ],
            [
              text("돌봄기관", "Care provider"),
              text("동의 기반 실증 협력", "Pilot with consent"),
            ],
          ],
        },
        {
          kind: "compare",
          title: text(
            "안부 확인의 빈틈을 줄입니다",
            "Closing the gaps in check-ins",
          ),
          note: text(
            "문제 인식  ·  가족의 연락 부담과 어르신의 이용 장벽",
            "Problem  ·  Family contact burden and barriers for elders",
          ),
          items: [
            [
              text("연락을 잊는 바쁜 가족", "Busy family forgets calls"),
              text("매일 정해진 시간의 전화", "Daily scheduled call"),
            ],
            [
              text("설치가 어려운 앱", "Hard-to-install apps"),
              text("쓰던 전화로 편하게 대화", "Chat on the usual phone"),
            ],
            [
              text("뒤늦은 안부 확인", "Check-ins that come late"),
              text("확인할 내용을 가족에게 전달", "Key points sent to family"),
            ],
          ],
        },
        {
          kind: "flow",
          title: text(
            "전화에서 가족의 확인까지",
            "From the call to family follow-up",
          ),
          note: text(
            "서비스 흐름  ·  응급 진단 대신 직접 확인을 돕습니다",
            "Service flow  ·  Supports direct check-ins, not emergency diagnosis",
          ),
          items: [
            [
              text("예약", "Schedule"),
              text("시간·동의 설정", "Set time &\nconsent"),
            ],
            [
              text("AI 통화", "AI call"),
              text("일상·식사 질문", "Daily life &\nmeal questions"),
            ],
            [
              text("요약", "Summary"),
              text("확인 항목 정리", "Check items\nsummarized"),
            ],
            [
              text("가족 확인", "Follow-up"),
              text("필요하면 연락", "Contact if\nneeded"),
            ],
          ],
          outcome: text(
            "대화 → 요약 → 확인이 하나의 경험으로 연결됩니다",
            "Call → summary → follow-up, one connected experience",
          ),
        },
        {
          kind: "kpi",
          title: text(
            "작은 실증으로 사용성을 검증",
            "Validate usability in a small pilot",
          ),
          note: text(
            "검증 계획  ·  20가구 / 4주 가상 실험",
            "Validation plan  ·  20 households / 4-week sample experiment",
          ),
          metrics: [
            ["80%", text("통화 완료율 목표", "Call completion target")],
            [
              text("3분", "3 min"),
              text("가족 확인 시간 목표", "Family check time goal"),
            ],
            ["70%", text("재사용 의향 목표", "Reuse intent target")],
          ],
          items: [
            [
              text("지표", "Metric"),
              text("측정 방법", "How measured"),
              text("판정 기준", "Pass criterion"),
            ],
            [
              text("통화 완료율", "Call completion"),
              text("통화 종료 기록", "Call end logs"),
              text("주간 80% 이상", "80%+ weekly"),
            ],
            [
              text("가족 확인 시간", "Family check time"),
              text("알림 확인 로그", "Alert view logs"),
              text("중앙값 3분 이내", "Median under 3 min"),
            ],
            [
              text("재사용 의향", "Reuse intent"),
              text("실증 후 설문", "Post-pilot survey"),
              text("긍정 응답 70%", "70% positive"),
            ],
          ],
        },
        {
          kind: "segments",
          title: text(
            "사용자와 구매자를 구분합니다",
            "Separating users from buyers",
          ),
          note: text(
            "초기 시장  ·  가족 구독부터 지역 실증으로",
            "Early market  ·  From family subscriptions to local pilots",
          ),
          items: [
            [
              text("사용자: 어르신", "User: Elder"),
              text("전화만 받는 이용 경험", "Just answer the phone"),
              text(
                "이용 장벽 ↓\n별도 앱 설치 없음",
                "Lower barrier ↓\nNo separate app",
              ),
            ],
            [
              text("고객: 성인 자녀", "Buyer: Adult child"),
              text("멀리 사는 부모님 안부", "Parents who live far"),
              text(
                "구독 의사 검증\n가족 인터뷰 → 실증",
                "Subscription intent\nInterviews → pilot",
              ),
            ],
            [
              text("파트너: 돌봄기관", "Partner: Care org"),
              text("참여 가족 모집·안내", "Recruits families"),
              text(
                "소개 기반 모집\n동의·철회 함께 확인",
                "Referral recruiting\nConsent & withdrawal",
              ),
            ],
          ],
        },
        {
          kind: "business",
          title: text(
            "이용과 지불이 연결되는 구독",
            "A subscription linking use and payment",
          ),
          note: text(
            "사업모델  ·  가격과 비용은 가상 가설입니다",
            "Business model  ·  Prices and costs are sample assumptions",
          ),
          items: [
            [
              text("가족 고객", "Family customer"),
              text("구독 선택·요약 확인", "Subscribe, read\nsummaries"),
            ],
            [
              text("말벗 서비스", "Daily Hello"),
              text("예약·전화·요약 운영", "Scheduling, calls,\nsummaries"),
            ],
            [
              text("어르신", "Elders"),
              text("전화로 일상 이야기", "Chats about their\nday by phone"),
            ],
          ],
          labels: [
            text("구독료", "Subscription"),
            text("안부 전화", "Check-in\ncalls"),
            text("요약 제공", "Summaries"),
          ],
          outcome: text(
            "월 9,900원 가정  −  통신·AI·상담 비용  =  검증할 수익",
            "$7.99/mo  −  telecom, AI, support costs  =  margin to test",
          ),
        },
        {
          kind: "table",
          title: text(
            "전화와 요약에 집중한 차별점",
            "Differentiation: calls and summaries",
          ),
          note: text(
            "경쟁 비교  ·  가상 서비스 유형 비교, 특정 기업 평가 아님",
            "Competition  ·  Compares sample service types, not specific companies",
          ),
          items: [
            [
              text("기준", "Criterion"),
              text("수동 전화", "Manual calls"),
              text("앱형 돌봄", "App-based care"),
              text("말벗 예시", "Daily Hello"),
            ],
            [
              text("어르신 이용", "Elder use"),
              text("전화 수신", "Receive call"),
              text("앱 설치", "Install app"),
              text("전화 수신", "Receive call"),
            ],
            [
              text("가족 확인", "Family check"),
              text("직접 대화", "Talk directly"),
              text("활동 조회", "View activity"),
              text("안부 요약", "Check-in summary"),
            ],
            [
              text("연락 규칙", "Contact rule"),
              text("가족 일정", "Family schedule"),
              text("알림 설정", "Alert settings"),
              text("예약 전화", "Scheduled call"),
            ],
            [
              text("확인 역할", "Who checks"),
              text("가족", "Family"),
              text("가족·기관", "Family, care org"),
              text("가족 직접 확인", "Direct by family"),
            ],
          ],
        },
        {
          kind: "team",
          title: text(
            "기술과 돌봄을 함께 운영합니다",
            "Running technology and care together",
          ),
          note: text(
            "가상 팀  ·  책임과 산출물을 명확히 나눕니다",
            "Sample team  ·  Responsibilities and deliverables clearly split",
          ),
          lead: [
            text("사업 책임자", "Business lead"),
            text("제품·실증 기준 통합", "Unifies product & pilot"),
          ],
          items: [
            [
              text("개발 담당", "Development lead"),
              text(
                "전화 연결·요약\n시제품 운영",
                "Call setup, summaries\nPrototype operation",
              ),
            ],
            [
              text("돌봄 담당", "Care lead"),
              text(
                "질문·동의 검토\n이용 경험 점검",
                "Question & consent\nreview, UX checks",
              ),
            ],
            [
              text("고객 담당", "Customer lead"),
              text(
                "가족 모집·상담\n피드백 기록",
                "Family recruiting,\nsupport, feedback",
              ),
            ],
          ],
        },
        {
          kind: "roadmap",
          title: text(
            "12주, 실증에서 구독 개선까지",
            "12 weeks: pilot to subscription fixes",
          ),
          note: text(
            "실행 계획  ·  각 단계의 통과 기준을 먼저 정합니다",
            "Execution plan  ·  Set each stage's pass criteria first",
          ),
          items: [
            [
              text("01 / 1~4주", "01 / Wk 1-4"),
              text("시제품 준비", "Prototype prep"),
              text("전화·요약·동의 구현", "Call, summary, consent"),
              text("산출물: 동작 시제품", "Output:\nworking prototype"),
            ],
            [
              text("02 / 5~8주", "02 / Wk 5-8"),
              text("20가구 실증", "20-household pilot"),
              text("사용 경험·비용 측정", "Measure UX and cost"),
              text("기준: 통화 목표 확인", "Criterion:\ncall target met"),
            ],
            [
              text("03 / 9~12주", "03 / Wk 9-12"),
              text("구독 개선", "Subscription fixes"),
              text("가격·안내 흐름 조정", "Tune price & guidance"),
              text("결정: 유료 전환 검토", "Decision:\nreview paid conversion"),
            ],
          ],
        },
        {
          kind: "ask",
          title: text(
            "첫 실증을 함께할 파트너",
            "Partners for our first pilot",
          ),
          note: text(
            "요청 사항  ·  가상 예시이며 실제 모집 공고가 아닙니다",
            "Ask  ·  A sample, not a real call for participants",
          ),
          headline: text(
            "20가구의 안부 경험을 함께 검증합니다",
            "Let's validate check-ins with 20 households",
          ),
          items: [
            [
              text("지역 돌봄기관", "Local care org"),
              text(
                "참여 가족 소개\n동의 안내 협력",
                "Introduce families\nHelp with consent info",
              ),
            ],
            [
              text("현장 담당자", "Field staff"),
              text(
                "통화 경험 관찰\n불편 사항 기록",
                "Observe call\nexperience\nLog pain points",
              ),
            ],
            [
              text("공유할 결과", "Results we share"),
              text(
                "완료율·확인 시간\n운영 비용 리포트",
                "Completion, check time\nOperating cost report",
              ),
            ],
          ],
          outcome: text(
            "4주 실험 결과로 다음 단계의 진행 여부를 결정합니다",
            "The 4-week results decide whether we proceed",
          ),
        },
      ],
    },
    local: {
      name: text("골목한끼 · 가상 예시", "Alley Lunch · Sample"),
      customer: text(
        "동네 직장인과 1인 가구",
        "Local office workers and solo households",
      ),
      description: text(
        "동네 식당의 예약 도시락을 가까운 거점에서 전달",
        "Pre-ordered lunch boxes from local restaurants, handed over at a nearby hub",
      ),
      slides: [
        {
          kind: "cover",
          title: text(
            "골목한끼, 동네가 만드는 점심",
            "Alley Lunch:\nlunch from the block",
          ),
          note: text(
            "예약 수요와 골목의 식당을 연결\n가까운 거점에서 찾는 한 끼",
            "Pre-orders meet neighborhood restaurants\nA meal from a nearby hub",
          ),
          promise: text(
            "동네 자원을 연결해 점심 동선을 줄입니다",
            "Local links cut the lunch commute",
          ),
          items: [
            [
              text("식당", "Restaurant"),
              text("예약 수량만 조리", "Cook to order only"),
            ],
            [text("거점", "Hub"), text("도보로 편하게 수령", "Pickup on foot")],
            [
              text("직장인", "Office worker"),
              text("기다림 없는 점심", "Lunch with no wait"),
            ],
          ],
        },
        {
          kind: "compare",
          title: text(
            "기다림과 수요 예측을 바꿉니다",
            "Changing waits and demand forecasts",
          ),
          note: text(
            "지역 문제  ·  한 골목 안의 정보와 주문이 흩어져 있습니다",
            "Local problem  ·  Information and orders are scattered across one block",
          ),
          items: [
            [
              text("직장인의 점심 대기", "Lunch queues for workers"),
              text("시간 지정 예약 수령", "Timed reserved pickup"),
            ],
            [
              text("식당의 불확실한 수요", "Restaurants guess demand"),
              text("마감 주문 수량으로 준비", "Prep for the cutoff count"),
            ],
            [
              text("흩어진 메뉴와 공간", "Menus and spaces apart"),
              text("공유 거점에서 연결", "Linked at a shared hub"),
            ],
          ],
        },
        {
          kind: "resources",
          title: text(
            "골목의 자원이 하나의 운영망으로",
            "Local assets, one operating network",
          ),
          note: text(
            "지역 자원  ·  새로운 시설보다 기존 식당·공간을 연결",
            "Local assets  ·  Connect existing restaurants and spaces, not new facilities",
          ),
          hub: [
            text("골목한끼", "Alley Lunch"),
            text("예약·정산·운영 조율", "Booking, billing, ops"),
          ],
          items: [
            [
              text("동네 식당", "Restaurants"),
              text("대표 메뉴·조리", "Menu and cooking"),
            ],
            [
              text("공유 공간", "Shared space"),
              text("점심 수령 거점", "Lunch pickup hub"),
            ],
            [
              text("상인회", "Merchants' group"),
              text("고객 모집·안내", "Recruits customers"),
            ],
            [
              text("현장 운영자", "Site operator"),
              text("전달·위생 점검", "Handoff & hygiene"),
            ],
          ],
        },
        {
          kind: "flow",
          title: text(
            "예약부터 수령까지 네 단계",
            "Four steps from booking to pickup",
          ),
          note: text(
            "고객 경험  ·  예약 마감 시간이 조리 수량을 결정합니다",
            "Customer experience  ·  The booking cutoff decides how much is cooked",
          ),
          items: [
            [
              text("메뉴 예약", "Book menu"),
              text("전날 메뉴 선택", "Pick the menu\nthe day before"),
            ],
            [
              text("오전 마감", "AM cutoff"),
              text("수량 확정·정산", "Confirm count\n& settle"),
            ],
            [
              text("조리·전달", "Cook & send"),
              text("거점 도착 확인", "Check arrival\nat the hub"),
            ],
            [
              text("점심 수령", "Pickup"),
              text("지정 시간 픽업", "Pickup at the\nset time"),
            ],
          ],
          outcome: text(
            "예약 수량 → 준비 수량 → 수령 기록으로 낭비를 확인합니다",
            "Booked → prepared → picked up: check the waste",
          ),
        },
        {
          kind: "segments",
          title: text(
            "도보 10분 상권에서 먼저 검증",
            "Validate first in a 10-minute walk area",
          ),
          note: text(
            "고객·상권  ·  3개 식당 / 30명 가상 실험",
            "Customers & trade area  ·  3 restaurants / 30 people sample experiment",
          ),
          items: [
            [
              text("직장인", "Office worker"),
              text("점심 대기·이동 부담", "Waiting, travel burden"),
              text(
                "오피스 게시판\n정기 주문 가설",
                "Office boards\nRegular orders\n(hypothesis)",
              ),
            ],
            [
              text("1인 가구", "Solo households"),
              text("한 끼 선택·조리 부담", "Meal choice & prep"),
              text(
                "동네 커뮤니티\n재주문 의향 확인",
                "Local communities\nCheck reorder intent",
              ),
            ],
            [
              text("식당·거점", "Restaurants & hubs"),
              text("조리·전달 시간 조율", "Syncing cook & handoff"),
              text(
                "반경 10분 운영\n수령 지연 측정",
                "10-min radius ops\nMeasure pickup delay",
              ),
            ],
          ],
        },
        {
          kind: "budget",
          title: text(
            "한 주문의 수익을 분해합니다",
            "Breaking down the profit on one order",
          ),
          note: text(
            "단위 수익  ·  가상 도시락 판매가 8,000원",
            "Unit profit  ·  Sample lunch box price $8.00",
          ),
          total: text("운영 몫 1,000원", "Ops share $1.00"),
          items: [
            [text("식당 대금", "Restaurant"), 70, text("7,000", "$7.00")],
            [text("거점 이용", "Hub use"), 4, text("400", "$0.40")],
            [text("포장·전달", "Pack & send"), 3, text("300", "$0.30")],
            [text("운영 잔여", "Remainder"), 3, text("300", "$0.30")],
          ],
          outcome: text(
            "식당 대금 제외 후\n거점·전달 비용을 검증\n단위: 원 (가상 가설)",
            "After restaurant payout,\ncheck hub & delivery costs\nUnit: USD (sample assumption)",
          ),
        },
        {
          kind: "team",
          title: text(
            "지역 운영의 책임을 나눕니다",
            "Dividing local operating duties",
          ),
          note: text(
            "가상 팀  ·  주문·조리·현장 품질을 함께 관리",
            "Sample team  ·  Orders, cooking and on-site quality managed together",
          ),
          lead: [
            text("지역 운영 책임", "Local ops lead"),
            text("운영 기준·파트너 협의", "Standards, partner talks"),
          ],
          items: [
            [
              text("식당 협력", "Restaurant liaison"),
              text(
                "메뉴·조리 시간\n수량 확인표",
                "Menu & cooking times\nQuantity checklist",
              ),
            ],
            [
              text("현장 운영", "Site operations"),
              text(
                "거점 위생·전달\n수령 기록",
                "Hub hygiene & handoff\nPickup log",
              ),
            ],
            [
              text("주문 관리", "Order management"),
              text(
                "예약·고객 문의\n정산 리포트",
                "Booking & inquiries\nSettlement report",
              ),
            ],
          ],
        },
        {
          kind: "roadmap",
          title: text(
            "운영 기준을 만든 뒤 거점을 확장",
            "Set operating standards, then expand hubs",
          ),
          note: text(
            "확장 경로  ·  이동 거리보다 운영 품질을 먼저 검증",
            "Expansion path  ·  Validate operating quality before travel distance",
          ),
          items: [
            [
              text("1개월", "Month 1"),
              text("한 거점 실험", "Single-hub trial"),
              text("3개 식당·30명 가정", "3 restaurants,\n30 people assumed"),
              text("기준: 수령 시간 확인", "Criterion:\npickup time check"),
            ],
            [
              text("2개월", "Month 2"),
              text("식당 추가", "Add restaurants"),
              text("재주문·메뉴 구성 개선", "Reorders & menu mix"),
              text("산출물: 운영 매뉴얼", "Output:\noperations manual"),
            ],
            [
              text("3개월", "Month 3"),
              text("이웃 골목 확장", "Nearby blocks"),
              text("같은 운영 기준 적용", "Apply same standards"),
              text("기준: 거점별 비용 확인", "Criterion:\ncost per hub check"),
            ],
          ],
        },
        {
          kind: "ask",
          title: text(
            "우리 골목의 첫 점심을 함께",
            "Our block's first lunch, together",
          ),
          note: text(
            "협력 요청  ·  가상 예시, 지역별 조건을 고쳐 쓰세요",
            "Ask  ·  A sample: adapt the terms to your area",
          ),
          headline: text(
            "식당 3곳과 수령 공간 1곳을 찾습니다",
            "Looking for 3 restaurants and 1 pickup space",
          ),
          items: [
            [
              text("참여 식당", "Restaurants"),
              text(
                "대표 메뉴 제공\n예약 조리 협력",
                "Offer signature menus\nCook to booked orders",
              ),
            ],
            [
              text("공유 공간", "Shared space"),
              text(
                "점심 수령 공간\n위생 관리 협의",
                "Lunch pickup space\nHygiene arrangements",
              ),
            ],
            [
              text("상인회", "Merchants' group"),
              text(
                "고객 모집·안내\n4주 결과 공유",
                "Recruit customers\nShare 4-week results",
              ),
            ],
          ],
          outcome: text(
            "고객 재주문과 식당의 운영 부담을 함께 확인합니다",
            "We check customer reorders and restaurant workload together",
          ),
        },
      ],
    },
    psst: {
      name: text("다시컵 · 가상 예시", "CupLoop · Sample"),
      customer: text(
        "대학가 카페와 테이크아웃 고객",
        "Campus-area cafes and takeout customers",
      ),
      description: text(
        "캠퍼스 다회용 컵 공동 대여·반납·세척",
        "Shared reusable-cup rental, return and washing for campuses",
      ),
      slides: [
        {
          kind: "cover",
          title: text(
            "다시컵, 컵을 돌려 쓰는\n캠퍼스",
            "CupLoop: a campus\nthat reuses cups",
          ),
          note: text(
            "카페 어디에서나 빌리고 반납\n공동 회수·세척으로 운영 부담을 줄입니다",
            "Borrow and return at any cafe\nShared pickup and washing cut the workload",
          ),
          promise: text(
            "P → S → S → T  실행 가능한 순환 운영",
            "P → S → S → T  A loop that works",
          ),
          items: [
            [
              text("문제", "Problem"),
              text("흩어진 반납·세척", "Scattered returns"),
            ],
            [
              text("해결", "Solution"),
              text("카페 공동 반납망", "Shared drop-offs"),
            ],
            [
              text("검증", "Validation"),
              text("6주 작은 실증", "Small 6-week pilot"),
            ],
          ],
        },
        {
          kind: "compare",
          title: text(
            "반납과 세척의 병목을 풀어냅니다",
            "Unblocking returns and washing",
          ),
          note: text(
            "P / 문제인식  ·  반복 사용을 막는 현장 제약",
            "P / Problem  ·  On-site constraints that block reuse",
          ),
          items: [
            [
              text("매번 개인 컵을 챙김", "Always carrying a cup"),
              text("가까운 카페에서 대여", "Borrow at a nearby cafe"),
            ],
            [
              text("반납 장소가 제각각", "Scattered return spots"),
              text("참여 카페 어디서나 반납", "Any partner cafe works"),
            ],
            [
              text("매장마다 세척 부담", "Each store washes alone"),
              text("공동 회수·세척 기준", "Shared wash standards"),
            ],
          ],
        },
        {
          kind: "flow",
          title: text(
            "컵 한 개가 다시 돌아오는 과정",
            "How one cup comes back",
          ),
          note: text(
            "S / 해결방안  ·  식별 코드로 대여·반납을 기록합니다",
            "S / Solution  ·  ID codes record each rental and return",
          ),
          items: [
            [
              text("대여", "Rent"),
              text("카페에서 컵 수령", "Get a cup\nat the cafe"),
            ],
            [
              text("반납", "Return"),
              text("참여 카페 반납", "Drop off at a\npartner cafe"),
            ],
            [
              text("세척", "Wash"),
              text("회수·위생 확인", "Pickup and\nhygiene check"),
            ],
            [
              text("재공급", "Resupply"),
              text("검사 후 재공급", "Inspect, then\nrestock"),
            ],
          ],
          outcome: text(
            "컵 식별 기록으로 분실과 회전 시간을 추적합니다",
            "Cup ID records track losses and turnaround time",
          ),
        },
        {
          kind: "kpi",
          title: text(
            "6주 실증의 판정 기준을 정합니다",
            "Setting pass criteria for the 6-week pilot",
          ),
          note: text(
            "S / 실현가능성  ·  카페 5곳 / 컵 200개 가상 실험",
            "S / Feasibility  ·  5 cafes / 200 cups sample experiment",
          ),
          metrics: [
            ["90%", text("반납률 목표", "Return rate target")],
            [
              text("5% 이하", "Under 5%"),
              text("분실률 목표", "Loss rate target"),
            ],
            [
              text("300원", "$0.30"),
              text("컵당 세척료 가정", "Assumed wash fee/cup"),
            ],
          ],
          items: [
            [
              text("지표", "Metric"),
              text("수집 자료", "Data collected"),
              text("목표·확인 기준", "Target / check"),
            ],
            [
              text("반납률", "Return rate"),
              text("대여·반납 기록", "Rental/return logs"),
              text("90% 이상", "90% or more"),
            ],
            [
              text("분실률", "Loss rate"),
              text("주간 재고 대조", "Weekly stock count"),
              text("5% 이하", "Under 5%"),
            ],
            [
              text("위생 관리", "Hygiene"),
              text("세척 검사 기록", "Wash inspection logs"),
              text("기준 충족 확인", "Standard met"),
            ],
          ],
        },
        {
          kind: "roadmap",
          title: text(
            "한 캠퍼스에서 인접 상권으로",
            "From one campus to adjacent districts",
          ),
          note: text(
            "S / 성장전략  ·  반복 이용이 확인된 뒤 확장합니다",
            "S / Growth  ·  Expand once repeat use is confirmed",
          ),
          items: [
            [
              text("1단계", "Stage 1"),
              text("공동 반납망", "Shared return net"),
              text("학생회·카페 안내", "Brief council & cafes"),
              text("지표: 첫 반납 경험", "Metric:\nfirst return experience"),
            ],
            [
              text("2단계", "Stage 2"),
              text("반복 이용", "Repeat use"),
              text("알림·운영 동선 개선", "Alerts & route fixes"),
              text("지표: 회전·분실률", "Metric:\nturnover, loss rate"),
            ],
            [
              text("3단계", "Stage 3"),
              text("인접 캠퍼스", "Nearby campuses"),
              text("운영 기준 재사용", "Reuse the standards"),
              text("지표: 신규 거점 원가", "Metric:\nnew-site unit cost"),
            ],
          ],
        },
        {
          kind: "business",
          title: text(
            "운영 구독과 세척 이용료",
            "Operating subscription and washing fees",
          ),
          note: text(
            "S / 시장·수익  ·  보증금은 매출과 구분합니다",
            "S / Market & revenue  ·  Deposits are kept apart from sales",
          ),
          items: [
            [
              text("카페 고객", "Cafe customer"),
              text("컵 대여·반납 안내", "Cup rental and\nreturn guidance"),
            ],
            [
              text("다시컵 운영", "CupLoop ops"),
              text("기록·회수 일정 관리", "Records & pickup\nscheduling"),
            ],
            [
              text("세척 파트너", "Wash partner"),
              text("공동 세척·위생 검사", "Shared washing,\nhygiene checks"),
            ],
          ],
          labels: [
            text("운영료", "Ops fee"),
            text("세척 위탁", "Wash\ncontract"),
            text("컵 공급", "Cup supply"),
          ],
          outcome: text(
            "매장 월 5만원  +  컵당 300원  −  회수·세척 원가 (가상)",
            "$40/store/mo  +  $0.30/cup  −  pickup & wash cost (sample)",
          ),
        },
        {
          kind: "team",
          title: text(
            "제품·위생·현장을 함께 설계",
            "Product, hygiene, field: one design",
          ),
          note: text(
            "T / 팀 구성  ·  가상 담당과 산출물을 실제 팀에 맞추세요",
            "T / Team  ·  Adapt the sample roles and outputs to your real team",
          ),
          lead: [
            text("사업 책임자", "Business lead"),
            text("실증·운영 기준 통합", "Unifies pilot, ops rules"),
          ],
          items: [
            [
              text("제품 담당", "Product lead"),
              text(
                "식별·대여 시스템\n기록 대시보드",
                "ID & rental system\nRecords dashboard",
              ),
            ],
            [
              text("운영 담당", "Operations lead"),
              text(
                "카페 협력·회수\n운영 동선표",
                "Cafe liaison, pickup\nOps route chart",
              ),
            ],
            [
              text("위생 자문", "Hygiene advisor"),
              text(
                "검사 기준·방법\n세척 점검표",
                "Inspection standards\nWash checklist",
              ),
            ],
          ],
        },
        {
          kind: "gantt",
          title: text(
            "3개월, 준비부터 비용 검증까지",
            "3 months, from prep to cost validation",
          ),
          note: text(
            "일정·사업비  ·  가상 총액 1,000만원: 컵 300 / 개발 300 / 운영 400",
            "Schedule & budget  ·  Sample total $10K: cups 3 / dev 3 / ops 4 ($K)",
          ),
          periods: [
            text("1~2주", "Wk 1-2"),
            text("3~4주", "Wk 3-4"),
            text("5~6주", "Wk 5-6"),
            text("7~8주", "Wk 7-8"),
            text("9~10주", "Wk 9-10"),
            text("11~12주", "Wk 11-12"),
          ],
          items: [
            [
              text("컵·카페 준비", "Cup & cafe prep"),
              0,
              2,
              text("컵·참여 모집", "Cups, recruiting"),
            ],
            [
              text("시스템 개발", "System build"),
              0,
              3,
              text("대여·반납 기록", "Rental/return logs"),
            ],
            [
              text("6주 운영 실증", "6-wk pilot run"),
              2,
              3,
              text("5~10주 현장 운영", "Wk 5-10 field ops"),
            ],
            [
              text("평가·확장 검토", "Review, expand"),
              5,
              1,
              text("평가·정리", "Review"),
            ],
          ],
        },
      ],
    },
    rnd: {
      name: text("센스메이트 · 가상 예시", "SenseMate · Sample"),
      customer: text(
        "중소 제조기업 설비 관리자",
        "Equipment managers at small and mid-size manufacturers",
      ),
      description: text(
        "산업설비 센서 기반 이상 감지·유지보수 R&D",
        "R&D on sensor-based anomaly detection and maintenance for industrial equipment",
      ),
      slides: [
        {
          kind: "cover",
          title: text(
            "센스메이트\n설비 이상을 먼저 발견",
            "SenseMate\nCatch faults first",
          ),
          note: text(
            "센서와 엣지 분석을 연결하는\n산업설비 예지보전 기술 개발",
            "Linking sensors with edge analytics\nPredictive-maintenance tech for industry",
          ),
          promise: text(
            "정부 R&D 과제 발표  ·  자체 구성 예시",
            "Gov't R&D project pitch  ·  Sample",
          ),
          items: [
            [
              text("개발 목표", "Dev goal"),
              text("설비 이상 조기 감지", "Early fault alerts"),
            ],
            [
              text("추진 기간", "Duration"),
              text("2개 연차 가상 계획", "2-year sample plan"),
            ],
            [
              text("실증 현장", "Pilot site"),
              text("중소 제조라인 가정", "Small factory line"),
            ],
          ],
        },
        {
          kind: "compare",
          title: text(
            "사후 정비에서 상태 기반 정비로",
            "Reactive to condition-based upkeep",
          ),
          note: text(
            "개발 필요성  ·  설비의 상태 데이터가 정비 판단으로 이어져야 합니다",
            "Need  ·  Equipment condition data must lead to maintenance decisions",
          ),
          items: [
            [
              text("고장 후 설비 정지", "Downtime after a failure"),
              text("이상 징후를 사전 알림", "Early anomaly warnings"),
            ],
            [
              text("정기 순회·수동 기록", "Rounds and manual logs"),
              text("센서로 상태 연속 수집", "Sensors log state nonstop"),
            ],
            [
              text("개별 경험에 의존", "Depends on experience"),
              text("평가 기준으로 판단 검증", "Criteria-based checks"),
            ],
          ],
        },
        {
          kind: "kpi",
          title: text(
            "정량 목표와 달성 기준",
            "Quantitative goals and pass criteria",
          ),
          note: text(
            "가상 R&D 목표  ·  시험 조건과 표본을 함께 제시합니다",
            "Sample R&D goals  ·  Test conditions and samples are shown together",
          ),
          metrics: [
            [
              text("90% 이상", "90% or more"),
              text("이상 감지 재현율", "Anomaly recall"),
            ],
            [
              text("5% 이하", "Under 5%"),
              text("정상 구간 오탐률", "False alarm rate"),
            ],
            [
              text("2초 이내", "Within 2 s"),
              text("알림 지연 시간", "Alert delay"),
            ],
          ],
          items: [
            [
              text("개발 지표", "Metric"),
              text("목표", "Target"),
              text("평가 조건", "Test conditions"),
            ],
            [
              text("감지 재현율", "Detection recall"),
              text("90% 이상", "90% or more"),
              text("고장 유형별 시험셋", "Test set per fault type"),
            ],
            [
              text("오탐률", "False alarms"),
              text("5% 이하", "Under 5%"),
              text("정상 구간 100시간", "100 h of normal data"),
            ],
            [
              text("알림 지연", "Alert delay"),
              text("2초 이내", "Within 2 s"),
              text("센서 입력→알림", "Sensor input → alert"),
            ],
          ],
        },
        {
          kind: "architecture",
          title: text(
            "센서에서 정비 판단까지",
            "From sensor to maintenance decision",
          ),
          note: text(
            "시스템 구성  ·  수집·분석·활용 계층의 인터페이스를 정의",
            "System  ·  Defines the interfaces between collect, analyze and use layers",
          ),
          items: [
            [
              text("활용 계층", "Use"),
              text("관리 대시보드", "Management dashboard"),
              text("정비 알림", "Maintenance alerts"),
            ],
            [
              text("분석 계층", "Analysis"),
              text("엣지 전처리", "Edge preprocessing"),
              text("이상 감지 모델", "Anomaly model"),
            ],
            [
              text("수집 계층", "Collection"),
              text("진동 센서", "Vibration"),
              text("온도 센서", "Temperature"),
              text("설비 메타데이터", "Asset data"),
            ],
          ],
        },
        {
          kind: "packages",
          title: text(
            "세 작업 패키지로 개발을 분담",
            "Three work packages share the build",
          ),
          note: text(
            "세부 개발 내용  ·  산출물과 통합 조건을 연결합니다",
            "Detailed development  ·  Links outputs to integration conditions",
          ),
          items: [
            [
              text("센서·수집", "Sensing & intake"),
              text(
                "노이즈·결측 처리\n설비별 표준 입력",
                "Noise & gap handling\nStandard asset input",
              ),
              text("산출물: 수집 모듈", "Output:\ncollection module"),
            ],
            [
              text("감지·추론", "Detect & infer"),
              text(
                "이상 유형 학습\n엣지 지연 최적화",
                "Learn anomaly types\nEdge latency tuning",
              ),
              text("산출물: 추론 모델", "Output:\ninference model"),
            ],
            [
              text("알림·실증", "Alerts & pilot"),
              text(
                "대시보드·통합\n현장 사용성 평가",
                "Dashboard, integration\nField usability review",
              ),
              text("산출물: 실증 리포트", "Output:\npilot report"),
            ],
          ],
        },
        {
          kind: "table",
          title: text(
            "시험과 현장 실증을 분리해 평가",
            "Lab tests and field pilots, scored apart",
          ),
          note: text(
            "평가 방법  ·  가상 계획, 시험기관·기준은 과제에 맞게 수정",
            "Evaluation  ·  Sample plan; adapt test bodies and criteria to your project",
          ),
          items: [
            [
              text("항목", "Item"),
              text("시험 데이터", "Test data"),
              text("평가 방법", "Method"),
              text("산출물", "Output"),
            ],
            [
              text("감지 성능", "Detection"),
              text("유형별 시험셋", "Per-type test set"),
              text("재현율·오탐률", "Recall & FP rate"),
              text("성능 평가표", "Performance table"),
            ],
            [
              text("추론 지연", "Latency"),
              text("연속 센서 입력", "Live sensor feed"),
              text("시간 로그 대조", "Timestamp matching"),
              text("지연 측정표", "Latency table"),
            ],
            [
              text("현장 안정성", "Field stability"),
              text("제조라인 2곳", "2 factory lines"),
              text("장애·가동 기록", "Fault/uptime logs"),
              text("실증 리포트", "Pilot report"),
            ],
            [
              text("정비 활용", "Maintenance use"),
              text("설비 담당자", "Equipment staff"),
              text("알림 확인 설문", "Alert survey"),
              text("개선 요구서", "Improvement list"),
            ],
          ],
        },
        {
          kind: "team",
          title: text(
            "주관·공동·실증 기관의 추진체계",
            "Lead, joint and pilot organizations",
          ),
          note: text(
            "가상 협업  ·  책임 기관과 검수 산출물을 명시합니다",
            "Sample collaboration  ·  Names the responsible org and acceptance outputs",
          ),
          lead: [
            text("주관기업", "Lead company"),
            text("통합·일정·성과 관리", "Integration & schedule"),
          ],
          items: [
            [
              text("주관 개발팀", "Lead dev team"),
              text(
                "수집·대시보드\n통합 시제품",
                "Collection, dashboard\nIntegrated prototype",
              ),
            ],
            [
              text("공동 연구기관", "Joint research org"),
              text(
                "감지 모델·평가\n성능 검증 보고서",
                "Detection model & eval\nPerformance report",
              ),
            ],
            [
              text("실증 협력기업", "Pilot partner"),
              text(
                "현장·설비 데이터\n사용성 평가서",
                "Site & equipment data\nUsability report",
              ),
            ],
          ],
        },
        {
          kind: "gantt",
          title: text(
            "연차별 개발 일정과 검증 관문",
            "Annual development schedule and gates",
          ),
          note: text(
            "2년·분기 단위 가상 계획  ·  산출물 기준으로 진행 여부 판단",
            "Sample 2-year plan by quarter  ·  Go/no-go decided by deliverables",
          ),
          periods: [
            text("1년 Q1", "Y1 Q1"),
            text("1년 Q2", "Y1 Q2"),
            text("1년 Q3", "Y1 Q3"),
            text("1년 Q4", "Y1 Q4"),
            text("2년 Q1", "Y2 Q1"),
            text("2년 Q2", "Y2 Q2"),
            text("2년 Q3", "Y2 Q3"),
            text("2년 Q4", "Y2 Q4"),
          ],
          items: [
            [
              text("데이터·수집", "Data & intake"),
              0,
              2,
              text("입력 표준", "Input standard"),
            ],
            [
              text("모델·엣지", "Model & edge"),
              1,
              4,
              text("성능·지연 검증", "Performance & latency"),
            ],
            [
              text("통합·현장 실증", "Merge & pilot"),
              4,
              3,
              text("통합 시제품", "Integrated prototype"),
            ],
            [
              text("평가·사업화", "Review, launch"),
              6,
              2,
              text("실증·도입 기준", "Pilot criteria"),
            ],
          ],
        },
        {
          kind: "budget",
          title: text(
            "개발 작업과 사업비를 연결합니다",
            "Linking development work to budget",
          ),
          note: text(
            "가상 사업비  ·  기관별·연차별 상세표는 과제 조건에 맞게 수정",
            "Sample budget  ·  Adapt per-org, per-year tables to your project terms",
          ),
          total: text("총 20,000만원", "Total $200K"),
          items: [
            [text("인건비", "Personnel"), 45, text("9,000", "$90K")],
            [text("장비·재료", "Equipment"), 25, text("5,000", "$50K")],
            [text("실증·시험", "Pilot & tests"), 20, text("4,000", "$40K")],
            [text("운영·기타", "Ops & other"), 10, text("2,000", "$20K")],
          ],
          outcome: text(
            "수집 장비 → 모델 개발\n→ 현장 시험에 자원 배분\n공식 인정 비목 확인 필요",
            "Collection gear → model dev\n→ resources go to field tests\nConfirm eligible budget items",
          ),
        },
        {
          kind: "roadmap",
          title: text(
            "실증 레퍼런스에서 반복 도입으로",
            "From pilot reference to repeat adoption",
          ),
          note: text(
            "사업화 전략  ·  가상 도입 경로와 수익 가설",
            "Commercialization  ·  Sample adoption path and revenue hypothesis",
          ),
          items: [
            [
              text("검증", "Validation"),
              text("실증기업 2곳", "2 pilot companies"),
              text("현장 성능·설치 조건", "Performance, setup"),
              text("산출물: 도입 사례", "Output:\nadoption case"),
            ],
            [
              text("초기 판매", "First sales"),
              text("설비별 패키지", "Per-asset packages"),
              text("장비·설치·운영 구독", "Gear, setup, ops fee"),
              text("가설: 연간 계약", "Hypothesis:\nannual contracts"),
            ],
            [
              text("확장", "Expand"),
              text("유지보수 파트너", "Service partners"),
              text("설비군별 모델 적용", "Models per asset class"),
              text("기준: 도입 원가 검증", "Criterion:\nadoption cost check"),
            ],
          ],
        },
        {
          kind: "effects",
          title: text(
            "기술 성과를 현장 가치로 연결",
            "Turning technical results into field value",
          ),
          note: text(
            "가상 기대효과  ·  실적이 아닌 목표, 실증에서 확인할 가설",
            "Sample impact  ·  Targets, not results; hypotheses to confirm in the pilot",
          ),
          items: [
            [
              "90%",
              text("이상 감지 목표", "Detection goal"),
              text(
                "유형별 재현율로\n기술 성능 확인",
                "Verify performance via\nrecall by fault type",
              ),
            ],
            [
              "20% ↓",
              text("비계획 정지 가설", "Unplanned stops"),
              text(
                "전후 가동 기록으로\n현장 효과 검증",
                "Verify on-site effect\nwith before/after logs",
              ),
            ],
            [
              text("2개 라인", "2 lines"),
              text("첫 실증 범위", "First pilot scope"),
              text(
                "현장별 도입 기준과\n운영 사례 확보",
                "Site adoption criteria\n& ops case studies",
              ),
            ],
          ],
        },
        {
          kind: "ask",
          title: text(
            "개발·평가·사업화의 연결",
            "Development, evaluation, commercialization",
          ),
          note: text(
            "정리  ·  센스메이트 가상 R&D 과제 예시",
            "Summary  ·  SenseMate sample R&D project",
          ),
          headline: text(
            "설비 데이터가 정비 의사결정이 되도록",
            "Turning equipment data into decisions",
          ),
          items: [
            [
              text("개발", "Development"),
              text(
                "수집·엣지·모델\n통합 시제품",
                "Intake, edge, model\nIntegrated prototype",
              ),
            ],
            [
              text("평가", "Evaluation"),
              text(
                "정량 목표·조건\n현장 시험 리포트",
                "Quantitative goals\nField test report",
              ),
            ],
            [
              text("사업화", "Commercialization"),
              text(
                "초기 실증 사례\n설비별 도입 패키지",
                "First pilot cases\nPer-asset packages",
              ),
            ],
          ],
          outcome: text(
            "기관 역할 · 정량 기준 · 연차 산출물을 함께 관리합니다",
            "Roles, criteria and annual deliverables, managed together",
          ),
        },
      ],
    },
  };
}
export function visualSlides(t, locale = "en") {
  const sample = visualSamples(locale)[t.id],
    chrome = chromeCopy(locale);
  return sample.slides.map((spec, i) =>
    builder(t, sample.name, i, spec, chrome),
  );
}
