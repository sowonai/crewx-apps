import { textStyle, fail, validateDeck } from "./model.mjs";
import { visualSamples, visualSlides } from "./visual-templates.mjs";
export const LOCALES = ["ko", "en"];
// Template names, slide names and sample content follow an explicit `locale` ("ko" or "en", default
// "en"). Nothing here reads a global: the UI and the server pass the host locale in, so both build
// the same deck. Stored decks keep whatever names they were created with.
export function listTemplates(locale = "en") {
  if (!LOCALES.includes(locale)) fail("LOCALE_INVALID");
  const text = (ko, en) => (locale === "ko" ? ko : en);
  return [
    {
      id: "tech",
      name: text("테크 창업 IR 피칭", "Tech startup IR pitch"),
      color: "#4f5fd0",
      background: "#ffffff",
      order: [
        text("표지", "Cover"),
        text("문제", "Problem"),
        text("해결", "Solution"),
        text("시제품·검증", "Prototype & validation"),
        text("시장·고객", "Market & customers"),
        text("사업모델", "Business model"),
        text("차별점", "Differentiation"),
        text("팀", "Team"),
        text("실행 계획", "Execution plan"),
        text("요청 사항", "Ask"),
      ],
      customerAt: 4,
      reason: text(
        "문제 비교·서비스 흐름·사업모델·검증 지표",
        "Problem comparison, service flow, business model, validation metrics",
      ),
    },
    {
      id: "local",
      name: text("로컬 창업 피칭", "Local startup pitch"),
      color: "#16806a",
      background: "#fbfaf4",
      order: [
        text("표지", "Cover"),
        text("지역 문제", "Local problem"),
        text("지역 자원", "Local resources"),
        text("해결", "Solution"),
        text("고객·상권", "Customers & trade area"),
        text("수익 구조", "Revenue structure"),
        text("팀", "Team"),
        text("지역 확장", "Local expansion"),
        text("요청 사항", "Ask"),
      ],
      customerAt: 4,
      reason: text(
        "지역 자원 연결·운영 흐름·단위 수익·거점 확장",
        "Local resource links, operating flow, unit profit, hub expansion",
      ),
    },
    {
      id: "psst",
      name: text("사업계획서형 (PSST)", "Business plan (PSST)"),
      color: "#aa6422",
      background: "#fffdf8",
      order: [
        text("표지", "Cover"),
        text("문제인식", "Problem"),
        text("해결방안", "Solution"),
        text("실현가능성", "Feasibility"),
        text("성장전략", "Growth strategy"),
        text("시장·수익", "Market & revenue"),
        text("팀 구성", "Team"),
        text("일정·예산", "Schedule & budget"),
      ],
      reason: text(
        "PSST 문제·해결 비교·실증 목표·추진체계·간트",
        "PSST problem, solution comparison, pilot goals, delivery structure, Gantt",
      ),
    },
    {
      id: "rnd",
      name: text("정부 R&D 과제 발표", "Government R&D project pitch"),
      color: "#1764a0",
      background: "#ffffff",
      order: [
        text("표지", "Cover"),
        text("개발 필요성", "Need for development"),
        text("정량 목표", "Quantitative goals"),
        text("시스템 구성", "System architecture"),
        text("세부 개발", "Detailed development"),
        text("평가 방법", "Evaluation method"),
        text("추진체계", "Delivery structure"),
        text("연차 일정", "Annual schedule"),
        text("사업비", "Project budget"),
        text("사업화", "Commercialization"),
        text("기대효과", "Expected impact"),
        text("정리", "Summary"),
      ],
      reason: text(
        "정량 목표·기술 구조·기관 협업·연차 일정·사업비 구성",
        "Quantitative goals, technical architecture, organization roles, annual schedule, budget breakdown",
      ),
    },
  ];
}
/** The listing the `templates` action returns and the gallery shows (no internal fields). */
export function templateCatalog(locale = "en") {
  return listTemplates(locale).map(({ customerAt, ...entry }) => entry);
}
export function createDeck({
  id,
  name,
  description,
  customer = "",
  template = "tech",
  sample = false,
  locale = "en",
}) {
  if (typeof sample !== "boolean") fail("SAMPLE_INVALID");
  if (!LOCALES.includes(locale)) fail("LOCALE_INVALID");
  const text = (ko, en) => (locale === "ko" ? ko : en);
  const t = listTemplates(locale).find((t) => t.id === template);
  if (!t) fail("TEMPLATE_INVALID");
  const example = sample ? visualSamples(locale)[t.id] : null;
  if (example) ({ name, description, customer } = example);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 200 ||
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 20000 ||
    typeof customer !== "string"
  )
    fail("BUSINESS_REQUIRED");
  const now = new Date().toISOString();
  const slides = example
    ? visualSlides(t, locale)
    : t.order.map((label, i) => ({
        id: `s${i + 1}`,
        revision: 1,
        name: label,
        background: t.background,
        elements: [
          {
            id: "title",
            type: "text",
            content: i === 0 ? name : label,
            bounds: { x: 48, y: 32, w: 864, h: 70 },
            rotation: 0,
            zOrder: 1,
            style: {
              ...textStyle,
              fontSize: 42,
              fontWeight: 700,
              color: t.color,
            },
          },
          {
            id: "accent",
            type: "shape",
            content: "",
            bounds: {
              x: t.id === "local" ? 48 : 0,
              y: 115,
              w: t.id === "local" ? 120 : 960,
              h: t.id === "psst" ? 4 : 8,
            },
            rotation: 0,
            zOrder: 0,
            decorative: true,
            style: { fill: t.color, stroke: "none", radius: 0 },
          },
          {
            id: "body",
            type: "text",
            content:
              i === 0
                ? description
                : i === t.customerAt
                  ? customer ||
                    text(
                      "고객을 입력하세요 (작성 필요)",
                      "Enter the customer (needs input)",
                    )
                  : text(
                      `${label}: 구체적인 내용을 작성하세요 (작성 필요)`,
                      `${label}: Write the details here (needs input)`,
                    ),
            bounds: { x: t.id === "local" ? 72 : 48, y: 170, w: 840, h: 260 },
            rotation: 0,
            zOrder: 2,
            style: { ...textStyle, fontSize: 28 },
          },
          {
            id: "footer",
            type: "text",
            content: `${i + 1} · ${name}`,
            bounds: { x: 48, y: 490, w: 864, h: 30 },
            rotation: 0,
            zOrder: 3,
            decorative: true,
            style: {
              ...textStyle,
              fontSize: 16,
              align: "right",
              color: "#64748b",
            },
          },
        ],
      }));
  return validateDeck({
    formatVersion: 1,
    id,
    revision: 1,
    canvas: { width: 960, height: 540, unit: "px" },
    metadata: {
      name: name.trim(),
      description,
      customer,
      template,
      createdAt: now,
      updatedAt: now,
    },
    slides,
    assets: [],
    importReport: [],
  });
}
