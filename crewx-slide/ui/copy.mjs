// Every sentence the App window shows lives in this one table, chosen by the host locale: a locale
// that starts with "ko" reads Korean, anything else (or none) reads English. Static HTML carries the
// English text and a data-copy* key that ui/app.js rewrites from this table.
//
// Not in this table, on purpose: text handed to agents and tools (read views, model context, action
// and error descriptions) stays English only, and so does a Host/server error message that is not
// listed under `errors`.
//
// A `{{name}}` slot is filled by `format`. A leaf that is an object with `one` and `other` picks
// `one` when the `n` variable is 1, so English can say "1 slide" and "2 slides".
export const COPY = {
  ko: {
    common: { close: "닫기", cancel: "취소" },
    home: {
      title: "슬라이드",
      connecting: "CrewX에 연결 중…",
      import: "PPTX 가져오기",
      startHeading: "새 프레젠테이션 시작하기",
      templatesHide: "템플릿 접기",
      templatesShow: "템플릿 펼치기",
      templatesLabel: "가상 예시 템플릿",
      recentHeading: "최근 프레젠테이션",
      reload: "새로 읽기",
      libraryLabel: "최근 프레젠테이션 목록",
      deckCount: { one: "{{n}}개", other: "{{n}}개" },
      untitled: "제목 없는 슬라이드",
      slides: { one: "{{n}}장", other: "{{n}}장" },
      cardMeta: "{{slides}} · {{date}}",
      open: "열기",
      cardLabel: "{{name}}, {{meta}}, 열기",
      empty:
        "아직 저장된 슬라이드가 없습니다. 위 템플릿으로 가상 예시를 만들거나 PPTX를 가져올 수 있습니다.",
      templateDetail: "{{reason}} · {{slides}} · {{order}}",
      templateLabel: "{{name}}. {{detail}}. 가상 예시로 시작",
      orderJoin: " → ",
      created: "가상 예시를 만들었습니다. 슬라이드에서 바로 고쳐 쓰세요.",
    },
    toolbar: {
      label: "슬라이드 편집 도구",
      file: "파일",
      undo: "실행 취소",
      redo: "다시 실행",
      insertTools: "삽입 도구",
      select: "선택 (Esc)",
      lineKind: "선 종류",
      insert: "삽입",
      slide: "장",
      design: "디자인",
      view: "보기",
      ai: "AI 도움",
      more: "더보기",
      format: "서식",
      video: "영상 미리보기와 설정",
      videoLabel: "영상",
      present: "발표",
      export: "PPTX 저장",
    },
    workspace: {
      rail: "장 목록",
      railScroll: "슬라이드 목록 스크롤",
      canvas: "슬라이드 직접 편집",
      canvasNamed: "슬라이드 직접 편집 · {{n}}/{{total}} · {{name}}",
      hint: "글자는 두 번 눌러 직접 편집 · 드래그로 이동 · 핸들로 크기 조절 · 방향키 이동 · Delete 삭제",
      thumbLabel: "{{n}}장 {{name}}",
      thumbTitle: "{{n}} {{name}}",
      formatAside: "선택 요소 서식",
      editCell: "표 셀 편집",
      editText: "슬라이드 글자 편집",
      newSlide: "새 슬라이드",
      copySuffix: " 복사",
      imageName: "그림",
      saved: "워크스페이스에 저장했습니다.",
    },
    menu: {
      save: "저장",
      reload: "새로 읽기 · 변경 비교",
      import: "PPTX 가져오기",
      export: "PPTX로 저장",
      home: "내 자료",
      image: "이미지",
      textBox: "텍스트 상자",
      shapes: "도형",
      table: "표",
      lines: "선",
      addSlide: "새 장",
      duplicateSlide: "장 복제",
      deleteSlide: "장 삭제",
      moveUp: "앞으로 이동",
      moveDown: "뒤로 이동",
      background: "배경색",
      theme: "테마 자동 변경",
      themeReason: "지원하지 않습니다 · 요소 서식으로 변경하세요",
      present: "발표",
      fit: "화면에 맞춤",
      read: "에이전트에게 보이는 내용",
      snapshot: "현재 장 이미지 보기 (선택)",
      help: "대화에서 함께 수정하기",
      redo: "다시 실행",
      format: "서식 패널 열기/닫기",
      video: "영상 미리보기와 설정",
    },
    shapes: {
      group: "도형",
      rect: "직사각형",
      roundRect: "모서리가 둥근 직사각형",
      ellipse: "타원",
      line: "선",
      arrow: "화살표",
      tableSize: "표 크기",
      tableCell: "{{cols}}열 × {{rows}}행",
    },
    draw: {
      select: "선택",
      text: "텍스트 상자",
      line: "선",
      arrow: "화살표",
      shape: "도형",
      hint: "{{tool}} · 드래그해서 그리기 · 클릭하면 기본 크기 · Esc 취소",
      newText: "새 텍스트",
      tableHeader: "항목 {{n}}",
      tableCell: "작성 필요",
    },
    save: {
      saved: "저장됨",
      dirty: "저장 안 됨",
      saving: "저장 중…",
      conflict: "충돌 · 내 편집 유지",
      pending: "작업 중 · 응답 대기",
      failed: "저장 실패 · 내 편집 유지",
      connecting: "연결 중…",
      connectingTitle: "CrewX에 연결 중…",
      save: "저장",
      count: { one: " · {{n}}장", other: " · {{n}}장" },
      hint: "누르면 저장 (Ctrl/Cmd+S)",
      dirtyAria: "{{label}}. 저장",
    },
    format: {
      heading: "요소 서식",
      title: "{{type}} 서식",
      closeAria: "서식 패널 닫기",
      empty1: "슬라이드에서 요소를 선택하세요.",
      empty2: "글자는 두 번 눌러 바로 고칩니다.",
      font: "글꼴",
      fontSize: "글꼴 크기",
      bold: "굵게",
      align: "정렬",
      left: "왼쪽",
      center: "가운데",
      right: "오른쪽",
      textColor: "글자색",
      fill: "채움",
      stroke: "테두리",
      strokeWidth: "선 두께",
      rotation: "회전",
      forward: "앞으로",
      backward: "뒤로",
      groupRotation: "그룹 회전은 지원하지 않습니다.",
      tableNote: "표의 셀을 두 번 눌러 글자를 고칩니다.",
      textNote: "글 내용은 슬라이드 위에서 직접 고칩니다.",
      type: {
        text: "텍스트",
        shape: "도형",
        line: "선",
        connector: "연결선",
        image: "그림",
        table: "표",
        group: "그룹",
      },
    },
    background: {
      title: "슬라이드 배경",
      message: "배경색을 선택하세요.",
      white: "흰색",
      blue: "연한 파랑",
      cream: "연한 크림",
    },
    help: {
      title: "CrewX 대화에서 함께 수정하기",
      body: "현재 화면 텍스트는 미저장 편집도 자동 공유합니다. 저장본 내용과 배치는 read_layout, 문자 지도는 format=map, 정확한 저장본은 read_slide format=detail로 읽습니다. 에이전트 수정은 열린 화면에 자동 반영됩니다. 내가 고친 부분은 유지하며, 같은 부분을 함께 고쳤을 때는 변경 비교에서 확인할 수 있습니다.",
    },
    share: {
      failed: "화면 공유 불가 · 텍스트 새로고침으로 재시도",
      failedWith: "화면 공유 불가: {{reason}}",
      pending: "화면 공유 대기",
      sharing: "화면 공유 중…",
      shared: "Host 화면 공유 요청 완료",
      unsupported: "Host에서 화면 공유를 지원하지 않습니다.",
    },
    agent: {
      title: "에이전트 읽기",
      shownTitle: "에이전트에게 보이는 내용",
      intro:
        "마지막으로 공유한 내용과 배치입니다. 미저장 편집도 포함하며, 이 읽기는 저장하지 않습니다. 이미지는 요청할 때만 현재 화면에서 만듭니다.",
      pick: "장 선택",
      pickOption: "{{n}}장 {{name}}",
      textLabel: "간결한 읽기 텍스트",
      detail: "현재 선택 상세 / 선택 없으면 현재 장 상세 (view JSON)",
      note: "저장본 수정은 read_layout → read_slide detail → patch_slide입니다. 미저장 화면 원격 수정은 지원하지 않습니다. 이 화면이 AI에 이미지를 자동 전송하지 않습니다.",
      refresh: "텍스트 새로고침",
      snapshot: "현재 장 이미지 보기 (선택)",
      imageAlt: "요청한 현재 장 PNG",
      imageNone: "이미지를 아직 만들지 않았습니다.",
      imageFailed:
        "현재 화면 게시 실패 · 문자 지도는 계속 사용할 수 있습니다. 이미지 조회는 다시 시도하세요.",
      imageStatus: "화면 v{{version}} PNG · {{state}}",
      imageStale: "오래된 이미지입니다. 다시 확인하세요.",
      imageCurrent: "조회한 현재 장 (미저장 편집 포함)",
    },
    result: {
      compareTitle: "저장된 자료와 비교",
      compareMessage:
        "내 편집은 아직 화면에 유지됩니다. 저장된 자료를 다시 열려면 확인하세요.",
      comparePath:
        "내 화면: {{mine}}\n저장된 자료: {{saved}}\n저장된 자료 {{slides}}",
      keepMine: "내 편집 유지",
      reopen: "저장된 자료 다시 열기",
      exportDone: "PPTX 저장 완료",
      fontNote:
        "글꼴은 포함되지 않습니다. 설치된 글꼴과 PowerPoint 줄바꿈을 확인하세요.",
      importTitle: "가져온 자료 확인",
      importClean: "기본 요소를 읽었습니다. 글꼴과 배치를 확인하세요.",
      importOpen: "새 자료로 열기",
    },
    present: {
      label: "App 영역 발표",
      end: "발표 종료",
      previous: "← 이전",
      next: "다음 →",
    },
    video: {
      panel: "영상 미리보기와 내보내기",
      preview: "영상 미리보기",
      previewSlide: "영상 미리보기 · {{n}}장 {{name}}",
      transport: "영상 재생 탐색",
      play: "재생",
      playAria: "미리보기 재생",
      pause: "일시 정지",
      pauseAria: "미리보기 일시 정지",
      scrubber: "영상 시간 · 장 경계 표시",
      valueText: "{{time}} / {{total}}, {{n}}장",
      slidePosition: "{{n}}장 / {{total}}장",
      slideHeading: "{{n}}장 · {{name}}",
      slideOne: "1장",
      total: "전체 {{time}}",
      totalInitial: "전체 0:00.0",
      boundary: "{{a}}장과 {{b}}장 경계",
      playNote:
        "각 장은 0.5초 동안 나타난 뒤 설정한 시간까지 멈춰 있습니다. 미리보기는 저장하지 않습니다.",
      sidebar: "영상 설정과 내보내기",
      sceneSettings: "장면 설정",
      duration: "장면 시간 (초)",
      motion: "시작 효과",
      timingNote:
        "재생 시간은 1~30초입니다. 장면 변경은 기존 저장·실행 취소 흐름을 사용합니다.",
      timingError: "장면 시간은 1~30초 사이의 정수로 입력하세요.",
      limit:
        "내보내기는 최대 20장·60초입니다. 장 수나 장면 시간을 줄여 주세요.",
      exportHeading: "MP4 내보내기",
      refreshTitle: "내보내기 상태 새로고침",
      refresh: "새로고침",
      noneStatic: "내보낸 영상이 없습니다.",
      canceling: "취소 중…",
      export: "MP4 내보내기",
      exportAgain: "다시 내보내기",
      resultLabel: "완료된 MP4",
      resultHeading: "내보낸 파일",
      spec: "{{time}} · {{size}}{{width}}×{{height}} · {{fps}} fps · 무음",
      revision: "저장본 {{n}}",
      staleDirty:
        "현재 편집 내용은 저장되지 않았습니다. 이 영상은 저장본 기준입니다.",
      staleChanged: "내보낸 뒤 저장본이 변경되었습니다.",
      current: "현재 저장본과 일치합니다.",
      revealFinder: "Finder에서 파일 보기",
      revealExplorer: "Explorer에서 파일 보기",
      revealed: "{{manager}}에서 완료된 MP4를 열었습니다.",
      fileManager: "파일 관리자",
      revealFailed:
        "Finder 또는 Explorer에서 파일을 열지 못했습니다. MP4 내보내기 결과는 그대로 유지됩니다. 다시 시도하세요.",
      back: "편집으로 돌아가기",
      unavailable:
        "이 CrewX 환경에서는 영상 기능을 사용할 수 없습니다. Slides 앱을 업데이트하세요.",
      statusFailed:
        "영상 상태를 읽지 못했습니다. 새로고침을 눌러 다시 확인하세요.",
      callFailed:
        "영상 요청을 완료하지 못했습니다. 상태를 새로고침한 뒤 다시 시도하세요.",
      unsavedTitle: "미저장 편집이 있습니다",
      unsavedMessage:
        "MP4는 저장된 버전으로 내보냅니다. 먼저 현재 편집을 저장한 뒤 내보내세요.",
      saveAndExport: "저장 후 MP4 내보내기",
      keepEditing: "계속 편집",
      motions: {
        none: "없음",
        fade: "서서히 나타나기",
        "slide-left": "옆에서 들어오기",
        "zoom-in": "확대",
      },
      job: {
        none: "아직 내보낸 영상이 없습니다.",
        preparing: "영상 내보내기 준비 중…",
        canceling: "영상 내보내기를 취소하고 있습니다…",
        rendering: "장면 렌더링 중… {{done}}/{{total}}",
        encoding: "MP4 인코딩 중…",
        done: "MP4 내보내기가 완료되었습니다.",
        canceled: "영상 내보내기를 취소했습니다. 다시 내보낼 수 있습니다.",
      },
      timing: {
        slide: "슬라이드",
        slideN: "{{n}}장",
        duration: "재생 시간",
        motion: "움직임",
        label: "{{where}} {{field}}",
      },
      errors: {
        FFMPEG_UNAVAILABLE:
          "FFmpeg를 찾지 못했습니다. FFmpeg를 설치한 뒤 다시 시도하세요.",
        FFMPEG_NO_H264:
          "설치된 FFmpeg에 H.264 인코더가 없습니다. libx264 지원 버전으로 다시 시도하세요.",
        VIDEO_LIMIT_SLIDES:
          "영상은 최대 20장까지 내보낼 수 있습니다. 장 수를 줄인 뒤 다시 시도하세요.",
        VIDEO_LIMIT_DURATION:
          "영상 길이는 최대 60초입니다. 장별 시간을 줄인 뒤 다시 시도하세요.",
        VIDEO_LIMIT_ASSETS:
          "사용하는 이미지가 너무 큽니다. 이미지 용량을 줄인 뒤 다시 시도하세요.",
        ASSET_NOT_FOUND:
          "슬라이드에 연결된 이미지를 찾지 못했습니다. 해당 이미지를 다시 가져온 뒤 시도하세요.",
        ASSET_CHANGED:
          "슬라이드 이미지가 바뀌었습니다. 최신 자료를 다시 연 뒤 시도하세요.",
        VIDEO_WORKER_LOST:
          "영상 작업이 중단되었습니다. 같은 저장본으로 다시 내보내세요.",
        VIDEO_DEADLINE: "영상 작업 시간이 초과되었습니다. 다시 내보내세요.",
        VIDEO_RENDER_FAILED:
          "장면을 렌더링하지 못했습니다. 내용을 확인한 뒤 다시 내보내세요.",
        VIDEO_SNAPSHOT_INVALID:
          "내보낼 저장본을 준비하지 못했습니다. 자료를 다시 연 뒤 시도하세요.",
        VIDEO_ENCODE_FAILED:
          "MP4 인코딩에 실패했습니다. FFmpeg의 libx264 지원과 저장 공간을 확인한 뒤 다시 시도하세요.",
        VIDEO_RENDERER_UNAVAILABLE:
          "렌더러를 시작하지 못했습니다. Slides 앱을 업데이트한 뒤 다시 시도하세요.",
        VIDEO_OUTPUT_INVALID:
          "완성된 영상 파일을 확인하지 못했습니다. 다시 내보내세요.",
        VIDEO_RENDERER_CHANGED:
          "렌더러가 바뀌어 영상 작업을 이어갈 수 없습니다. 다시 내보내세요.",
        VIDEO_WORKER_START_FAILED:
          "영상 작업을 시작하지 못했습니다. 상태를 새로고침한 뒤 다시 시도하세요.",
        VIDEO_BUSY:
          "다른 영상 작업이 진행 중입니다. 잠시 기다린 뒤 다시 시도하세요.",
        VIDEO_WORKSPACE_BUSY:
          "이 워크스페이스에서 다른 영상 작업이 진행 중입니다. 완료된 뒤 다시 시도하세요.",
        VIDEO_JOB_ACTIVE: "영상 작업이 이미 진행 중입니다. 잠시 기다려 주세요.",
        VIDEO_PLAN_INVALID:
          "영상 길이 설정을 확인하지 못했습니다. 장면 시간을 확인한 뒤 다시 시도하세요.",
        TIMING_INVALID: "장면 시간은 1~30초로 설정한 뒤 다시 시도하세요.",
        VIDEO_METADATA_INVALID:
          "영상 작업 정보를 읽지 못했습니다. 다시 내보내세요.",
        generic:
          "영상 내보내기를 완료하지 못했습니다. 다시 시도할 수 있습니다.",
      },
    },
    remote: {
      failed:
        "수정 내용을 가져오지 못했습니다. 새로 읽기에서 확인하세요. 내 편집은 유지됩니다.",
      notice: "에이전트가 {{message}}",
      fallback: "자료를 수정했습니다.",
      listJoin: "·",
      more: " 외 {{n}}장",
      changed: {
        one: "{{list}}장{{more}}을 수정했습니다.",
        other: "{{list}}장{{more}}을 수정했습니다.",
      },
      added: {
        one: "{{list}}장{{more}}을 추가했습니다.",
        other: "{{list}}장{{more}}을 추가했습니다.",
      },
      removed: {
        one: "{{list}}장{{more}}을 삭제했습니다.",
        other: "{{list}}장{{more}}을 삭제했습니다.",
      },
      keptMine: {
        one: " 내가 고친 {{n}}곳은 내 내용을 유지했습니다.",
        other: " 내가 고친 {{n}}곳은 내 내용을 유지했습니다.",
      },
      timingConflict:
        " {{items}} 항목에서 원격 수정과 충돌해 내 값을 유지했습니다.",
      otherKept: {
        one: " 그 외 {{n}}곳도 내 편집을 유지했습니다.",
        other: " 그 외 {{n}}곳도 내 편집을 유지했습니다.",
      },
      merged: " 내 편집과 함께 반영했습니다.",
    },
    toast: { compare: "변경 비교" },
    status: {
      reload:
        "저장된 자료가 바뀌었습니다. 내 편집은 유지됩니다. 파일 → 새로 읽기에서 비교하세요.",
      stillWorking: "작업이 계속 진행 중입니다. 완료 응답을 기다려 주세요.",
      cancelled: "확인을 취소했습니다. 내 편집은 유지됩니다.",
      pendingUnknown:
        "응답 확인 중입니다. 같은 작업을 다시 보내지 말고 완료 응답을 기다려 주세요.",
      pendingWaiting:
        "작업 또는 확인을 기다리고 있습니다. 완료 응답을 기다려 주세요.",
    },
    import: {
      report: {
        "layout-decoration":
          "레이아웃/마스터의 장식 요소는 완전히 재현하지 않습니다.",
        "group-rotation": "회전된 그룹의 내부 좌표는 근사입니다.",
        "external-image": "외부 또는 누락된 그림은 가져오지 않았습니다.",
        "unsupported-image":
          "이 그림 형식은 지원하지 않습니다. 원본 PPTX에 보존됩니다.",
        "image-crop": "그림 자르기는 기본 영역으로 가져왔습니다.",
        "table-style":
          "기본 표 구조를 가져왔습니다. 병합/개별 셀 서식은 확인하세요.",
        chart:
          "차트/SmartArt는 편집 가능한 요소로 변환하지 않았습니다. 원본 PPTX를 확인하세요.",
        smartart:
          "차트/SmartArt는 편집 가능한 요소로 변환하지 않았습니다. 원본 PPTX를 확인하세요.",
        "line-arrow": "원본 선의 화살표 모양은 유지되지 않았습니다.",
        "connector-relation": "원본 연결선의 끝점 관계는 확인이 필요합니다.",
        "rich-text": "한 텍스트 상자의 혼합 서식은 첫 서식으로 가져옵니다.",
        "text-fill": "텍스트 상자의 배경 서식은 확인하세요.",
        "shape-effect": "사용자 도형/효과는 일부만 재현됩니다.",
        animation: "애니메이션·전환은 가져오지 않았습니다.",
      },
    },
    export: {
      reveal: {
        Finder: "Finder에서 보기",
        Explorer: "탐색기에서 보기",
        generic: "저장 위치 보기",
      },
      opening: "저장 위치를 여는 중…",
      opened: "저장 파일을 선택하도록 요청했습니다.",
      notOpened: "저장 위치를 열지 못했습니다. 경로를 확인하세요.",
      failed: "저장 위치를 열지 못했습니다. PPTX 저장은 완료됐습니다.",
      errors: {
        EXPORT_NOT_FOUND:
          "파일을 찾을 수 없습니다. 표시된 저장 경로를 확인하세요.",
        FILE_MANAGER_UNSUPPORTED:
          "이 운영체제에서는 저장 위치 열기를 지원하지 않습니다.",
        FILE_MANAGER_UNAVAILABLE:
          "파일 관리자를 찾을 수 없습니다. 저장 파일은 유지됩니다.",
        FILE_MANAGER_TIMEOUT:
          "파일 관리자 응답을 기다리다 시간이 초과됐습니다. 저장 경로를 확인하세요.",
      },
    },
    errors: {
      CONNECT_WAIT: "CrewX 연결을 기다려 주세요.",
      TOOL_MISSING: "CrewX App 도구를 찾지 못했습니다.",
      PAGE_ERROR: "페이지 응답 오류",
      TOO_BIG: "자료가 너무 큽니다.",
      SHARE_LIMIT:
        "현재 장이 임시 화면 공유 한도를 넘었습니다. 텍스트는 계속 사용할 수 있습니다.",
      PUBLISH_INCOMPLETE: "현재 화면 게시가 완료되지 않았습니다.",
      HOST_REFUSED: "Host 화면 공유 요청 실패",
      PICK_PPTX: ".pptx 파일을 선택하세요. 구형 .ppt는 지원하지 않습니다.",
      PICK_SMALLER_FILE: "20MB 이하 파일을 선택하세요.",
      PICK_IMAGE: "PNG/JPEG/WebP 사진을 선택하세요.",
      ACTION_FAILED: "실행 실패",
      NO_RESULT: "결과를 받지 못했습니다.",
    },
  },
  en: {
    common: { close: "Close", cancel: "Cancel" },
    home: {
      title: "Slides",
      connecting: "Connecting to CrewX…",
      import: "Import PPTX",
      startHeading: "Start a new presentation",
      templatesHide: "Hide templates",
      templatesShow: "Show templates",
      templatesLabel: "Sample templates",
      recentHeading: "Recent presentations",
      reload: "Reload",
      libraryLabel: "Recent presentations list",
      deckCount: { one: "{{n}} deck", other: "{{n}} decks" },
      untitled: "Untitled deck",
      slides: { one: "{{n}} slide", other: "{{n}} slides" },
      cardMeta: "{{slides}} · {{date}}",
      open: "Open",
      cardLabel: "{{name}}, {{meta}}, open",
      empty:
        "No presentations saved yet. Create a sample from a template above, or import a PPTX.",
      templateDetail: "{{reason}} · {{slides}} · {{order}}",
      templateLabel: "{{name}}. {{detail}}. Start from this sample",
      orderJoin: " → ",
      created: "Sample created. Edit it right on the slides.",
    },
    toolbar: {
      label: "Slide editing tools",
      file: "File",
      undo: "Undo",
      redo: "Redo",
      insertTools: "Insert tools",
      select: "Select (Esc)",
      lineKind: "Line type",
      insert: "Insert",
      slide: "Slide",
      design: "Design",
      view: "View",
      ai: "AI help",
      more: "More",
      format: "Format",
      video: "Video preview and settings",
      videoLabel: "Video",
      present: "Present",
      export: "Save PPTX",
    },
    workspace: {
      rail: "Slide list",
      railScroll: "Slide list scroll area",
      canvas: "Edit slide directly",
      canvasNamed: "Edit slide directly · {{n}}/{{total}} · {{name}}",
      hint: "Double-click text to edit · Drag to move · Handles to resize · Arrow keys to nudge · Delete to remove",
      thumbLabel: "Slide {{n}} {{name}}",
      thumbTitle: "{{n}} {{name}}",
      formatAside: "Selected element format",
      editCell: "Edit table cell",
      editText: "Edit slide text",
      newSlide: "New slide",
      copySuffix: " copy",
      imageName: "Image",
      saved: "Saved to the workspace.",
    },
    menu: {
      save: "Save",
      reload: "Reload · Compare changes",
      import: "Import PPTX",
      export: "Save as PPTX",
      home: "My decks",
      image: "Image",
      textBox: "Text box",
      shapes: "Shapes",
      table: "Table",
      lines: "Line",
      addSlide: "New slide",
      duplicateSlide: "Duplicate slide",
      deleteSlide: "Delete slide",
      moveUp: "Move up",
      moveDown: "Move down",
      background: "Background color",
      theme: "Auto-change theme",
      themeReason: "Not supported · Change it in the element format",
      present: "Present",
      fit: "Fit to screen",
      read: "What the agent sees",
      snapshot: "View current slide image (optional)",
      help: "Edit together in the chat",
      redo: "Redo",
      format: "Open/close format panel",
      video: "Video preview and settings",
    },
    shapes: {
      group: "Shapes",
      rect: "Rectangle",
      roundRect: "Rounded rectangle",
      ellipse: "Ellipse",
      line: "Line",
      arrow: "Arrow",
      tableSize: "Table size",
      tableCell: "{{cols}} columns × {{rows}} rows",
    },
    draw: {
      select: "Select",
      text: "Text box",
      line: "Line",
      arrow: "Arrow",
      shape: "Shape",
      hint: "{{tool}} · Drag to draw · Click for the default size · Esc to cancel",
      newText: "New text",
      tableHeader: "Item {{n}}",
      tableCell: "To fill in",
    },
    save: {
      saved: "Saved",
      dirty: "Unsaved",
      saving: "Saving…",
      conflict: "Conflict · your edits kept",
      pending: "Working · waiting for a response",
      failed: "Save failed · your edits kept",
      connecting: "Connecting…",
      connectingTitle: "Connecting to CrewX…",
      save: "Save",
      count: { one: " · {{n}} slide", other: " · {{n}} slides" },
      hint: "Click to save (Ctrl/Cmd+S)",
      dirtyAria: "{{label}}. Save",
    },
    format: {
      heading: "Element format",
      title: "{{type}} format",
      closeAria: "Close format panel",
      empty1: "Select an element on the slide.",
      empty2: "Double-click text to edit it right there.",
      font: "Font",
      fontSize: "Font size",
      bold: "Bold",
      align: "Align",
      left: "Left",
      center: "Center",
      right: "Right",
      textColor: "Text color",
      fill: "Fill",
      stroke: "Outline",
      strokeWidth: "Line width",
      rotation: "Rotation",
      forward: "Bring forward",
      backward: "Send backward",
      groupRotation: "Rotating a group is not supported.",
      tableNote: "Double-click a table cell to edit its text.",
      textNote: "Edit the text directly on the slide.",
      type: {
        text: "Text",
        shape: "Shape",
        line: "Line",
        connector: "Connector",
        image: "Image",
        table: "Table",
        group: "Group",
      },
    },
    background: {
      title: "Slide background",
      message: "Choose a background color.",
      white: "White",
      blue: "Light blue",
      cream: "Light cream",
    },
    help: {
      title: "Edit together in a CrewX chat",
      body: "The text on the current screen is shared automatically, unsaved edits included. Saved content and layout are read with read_layout, the text map with format=map, and the exact saved deck with read_slide format=detail. Agent edits appear on the open screen automatically. Your own edits are kept; if you both changed the same part, check it with Compare changes.",
    },
    share: {
      failed: "Screen sharing unavailable · Retry with Refresh text",
      failedWith: "Screen sharing unavailable: {{reason}}",
      pending: "Screen share pending",
      sharing: "Sharing screen…",
      shared: "Host screen-share request complete",
      unsupported: "The host does not support screen sharing.",
    },
    agent: {
      title: "Agent view",
      shownTitle: "What the agent sees",
      intro:
        "This is the content and layout last shared. It includes unsaved edits, and this view is not saved. Images are made from the current screen only when requested.",
      pick: "Choose slide",
      pickOption: "Slide {{n}} {{name}}",
      textLabel: "Compact view text",
      detail:
        "Current selection detail / current slide detail if nothing is selected (view JSON)",
      note: "A saved deck is edited with read_layout → read_slide detail → patch_slide. Remote edits to an unsaved screen are not supported. This screen does not send images to the AI automatically.",
      refresh: "Refresh text",
      snapshot: "View current slide image (optional)",
      imageAlt: "PNG of the current slide, as requested",
      imageNone: "No image has been made yet.",
      imageFailed:
        "Publishing the current screen failed · The text map is still available. Try the image request again.",
      imageStatus: "Screen v{{version}} PNG · {{state}}",
      imageStale: "This image is out of date. Check again.",
      imageCurrent: "Current slide as requested (unsaved edits included)",
    },
    result: {
      compareTitle: "Compare with the saved deck",
      compareMessage:
        "Your edits are still on screen. To reopen the saved deck, confirm.",
      comparePath:
        "On screen: {{mine}}\nSaved: {{saved}}\nSaved deck: {{slides}}",
      keepMine: "Keep my edits",
      reopen: "Reopen the saved deck",
      exportDone: "PPTX saved",
      fontNote:
        "Fonts are not embedded. Check the installed fonts and PowerPoint line breaks.",
      importTitle: "Check the imported deck",
      importClean: "Basic elements were read. Check the fonts and layout.",
      importOpen: "Open as a new deck",
    },
    present: {
      label: "Presenting in the App area",
      end: "End presentation",
      previous: "← Previous",
      next: "Next →",
    },
    video: {
      panel: "Video preview and export",
      preview: "Video preview",
      previewSlide: "Video preview · slide {{n}} {{name}}",
      transport: "Video playback controls",
      play: "Play",
      playAria: "Play preview",
      pause: "Pause",
      pauseAria: "Pause preview",
      scrubber: "Video time · slide boundaries marked",
      valueText: "{{time}} / {{total}}, slide {{n}}",
      slidePosition: "Slide {{n}} / {{total}}",
      slideHeading: "Slide {{n}} · {{name}}",
      slideOne: "Slide 1",
      total: "Total {{time}}",
      totalInitial: "Total 0:00.0",
      boundary: "Boundary between slides {{a}} and {{b}}",
      playNote:
        "Each slide takes 0.5 seconds to appear, then stays still until the time you set. The preview is not saved.",
      sidebar: "Video settings and export",
      sceneSettings: "Scene settings",
      duration: "Scene duration (seconds)",
      motion: "Entrance effect",
      timingNote:
        "Duration is 1–30 seconds. Scene changes use the usual save and undo flow.",
      timingError:
        "Enter the scene duration as a whole number from 1 to 30 seconds.",
      limit:
        "Exports are limited to 20 slides and 60 seconds. Reduce the slide count or the scene durations.",
      exportHeading: "Export MP4",
      refreshTitle: "Refresh export status",
      refresh: "Refresh",
      noneStatic: "No exported video yet.",
      canceling: "Canceling…",
      export: "Export MP4",
      exportAgain: "Export again",
      resultLabel: "Completed MP4",
      resultHeading: "Exported file",
      spec: "{{time}} · {{size}}{{width}}×{{height}} · {{fps}} fps · No audio",
      revision: "Saved version {{n}}",
      staleDirty:
        "Your current edits are not saved. This video matches the saved version.",
      staleChanged: "The saved version changed after the export.",
      current: "Matches the current saved version.",
      revealFinder: "Show file in Finder",
      revealExplorer: "Show file in Explorer",
      revealed: "Opened the finished MP4 in {{manager}}.",
      fileManager: "the file manager",
      revealFailed:
        "Could not open the file in Finder or Explorer. The MP4 export result is unchanged. Try again.",
      back: "Back to editing",
      unavailable:
        "Video is not available in this CrewX environment. Update the Slides app.",
      statusFailed:
        "Could not read the video status. Press Refresh to check again.",
      callFailed:
        "The video request did not finish. Refresh the status, then try again.",
      unsavedTitle: "You have unsaved edits",
      unsavedMessage:
        "The MP4 is exported from the saved version. Save your current edits first, then export.",
      saveAndExport: "Save and export MP4",
      keepEditing: "Keep editing",
      motions: {
        none: "None",
        fade: "Fade in",
        "slide-left": "Slide in from the side",
        "zoom-in": "Zoom in",
      },
      job: {
        none: "No video has been exported yet.",
        preparing: "Preparing the video export…",
        canceling: "Canceling the video export…",
        rendering: "Rendering scenes… {{done}}/{{total}}",
        encoding: "Encoding the MP4…",
        done: "The MP4 export is complete.",
        canceled: "The video export was canceled. You can export again.",
      },
      timing: {
        slide: "Slide",
        slideN: "Slide {{n}}",
        duration: "Duration",
        motion: "Motion",
        label: "{{where}} {{field}}",
      },
      errors: {
        FFMPEG_UNAVAILABLE:
          "FFmpeg was not found. Install FFmpeg, then try again.",
        FFMPEG_NO_H264:
          "The installed FFmpeg has no H.264 encoder. Try again with a build that supports libx264.",
        VIDEO_LIMIT_SLIDES:
          "A video can have at most 20 slides. Reduce the slide count, then try again.",
        VIDEO_LIMIT_DURATION:
          "A video can be at most 60 seconds long. Shorten the scenes, then try again.",
        VIDEO_LIMIT_ASSETS:
          "The images in use are too large. Reduce the image size, then try again.",
        ASSET_NOT_FOUND:
          "An image used by a slide was not found. Import that image again, then try.",
        ASSET_CHANGED:
          "A slide image changed. Reopen the latest deck, then try again.",
        VIDEO_WORKER_LOST:
          "The video job stopped. Export again from the same saved version.",
        VIDEO_DEADLINE: "The video job timed out. Export again.",
        VIDEO_RENDER_FAILED:
          "A scene could not be rendered. Check the content, then export again.",
        VIDEO_SNAPSHOT_INVALID:
          "The saved version could not be prepared for export. Reopen the deck, then try again.",
        VIDEO_ENCODE_FAILED:
          "MP4 encoding failed. Check FFmpeg's libx264 support and the free disk space, then try again.",
        VIDEO_RENDERER_UNAVAILABLE:
          "The renderer could not start. Update the Slides app, then try again.",
        VIDEO_OUTPUT_INVALID:
          "The finished video file could not be verified. Export again.",
        VIDEO_RENDERER_CHANGED:
          "The renderer changed, so the video job cannot continue. Export again.",
        VIDEO_WORKER_START_FAILED:
          "The video job could not start. Refresh the status, then try again.",
        VIDEO_BUSY:
          "Another video job is running. Wait a moment, then try again.",
        VIDEO_WORKSPACE_BUSY:
          "Another video job is running in this workspace. Try again when it finishes.",
        VIDEO_JOB_ACTIVE:
          "A video job is already running. Please wait a moment.",
        VIDEO_PLAN_INVALID:
          "The video length settings could not be checked. Check the scene durations, then try again.",
        TIMING_INVALID:
          "Set the scene duration to 1–30 seconds, then try again.",
        VIDEO_METADATA_INVALID:
          "The video job information could not be read. Export again.",
        generic: "The video export did not finish. You can try again.",
      },
    },
    remote: {
      failed:
        "Could not fetch the agent's changes. Check them with Reload. Your edits are kept.",
      notice: "{{message}}",
      fallback: "The agent edited the deck.",
      listJoin: ", ",
      more: " and {{n}} more",
      changed: {
        one: "The agent edited slide {{list}}{{more}}.",
        other: "The agent edited slides {{list}}{{more}}.",
      },
      added: {
        one: "The agent added slide {{list}}{{more}}.",
        other: "The agent added slides {{list}}{{more}}.",
      },
      removed: {
        one: "The agent removed slide {{list}}{{more}}.",
        other: "The agent removed slides {{list}}{{more}}.",
      },
      keptMine: {
        one: " {{n}} conflicting edit of yours was kept.",
        other: " {{n}} conflicting edits of yours were kept.",
      },
      timingConflict:
        " Your value was kept where it conflicted with the agent's edit: {{items}}.",
      otherKept: {
        one: " {{n}} other conflicting edit of yours was kept.",
        other: " {{n}} other conflicting edits of yours were kept.",
      },
      merged: " Merged with your edits.",
    },
    toast: { compare: "Compare changes" },
    status: {
      reload:
        "The saved deck changed. Your edits are kept. Compare them in File → Reload.",
      stillWorking: "The action is still running. Wait for it to finish.",
      cancelled: "The confirmation was canceled. Your edits are kept.",
      pendingUnknown:
        "Checking for a response. Do not resend the same action; wait for it to finish.",
      pendingWaiting:
        "Waiting for an action or confirmation. Wait for it to finish.",
    },
    import: {
      report: {
        "layout-decoration":
          "Decorative elements of the layout or master are not fully reproduced.",
        "group-rotation":
          "Inner coordinates of a rotated group are approximate.",
        "external-image": "External or missing images were not imported.",
        "unsupported-image":
          "This image format is not supported. It stays in the original PPTX.",
        "image-crop": "Image cropping was imported as the default area.",
        "table-style":
          "The basic table structure was imported. Check merged cells and per-cell formatting.",
        chart:
          "Charts and SmartArt were not converted to editable elements. Check the original PPTX.",
        smartart:
          "Charts and SmartArt were not converted to editable elements. Check the original PPTX.",
        "line-arrow": "The arrowhead shape of the original line was not kept.",
        "connector-relation":
          "The end-point links of the original connector need checking.",
        "rich-text":
          "Mixed formatting in one text box is imported with the first format.",
        "text-fill": "Check the background formatting of the text box.",
        "shape-effect": "Custom shapes and effects are only partly reproduced.",
        animation: "Animations and transitions were not imported.",
      },
    },
    export: {
      reveal: {
        Finder: "Show in Finder",
        Explorer: "Show in Explorer",
        generic: "Show saved location",
      },
      opening: "Opening the saved location…",
      opened: "Asked the file manager to select the saved file.",
      notOpened: "Could not open the saved location. Check the path.",
      failed: "Could not open the saved location. The PPTX was saved.",
      errors: {
        EXPORT_NOT_FOUND: "The file was not found. Check the saved path shown.",
        FILE_MANAGER_UNSUPPORTED:
          "Opening the saved location is not supported on this operating system.",
        FILE_MANAGER_UNAVAILABLE:
          "The file manager was not found. The saved file is kept.",
        FILE_MANAGER_TIMEOUT:
          "Timed out waiting for the file manager. Check the saved path.",
      },
    },
    errors: {
      CONNECT_WAIT: "Wait for the CrewX connection.",
      TOOL_MISSING: "The CrewX App tool was not found.",
      PAGE_ERROR: "Invalid page response",
      TOO_BIG: "The deck is too large.",
      SHARE_LIMIT:
        "The current slide is over the temporary screen-share limit. The text is still available.",
      PUBLISH_INCOMPLETE: "Publishing the current screen did not finish.",
      HOST_REFUSED: "The host rejected the screen-share request",
      PICK_PPTX: "Choose a .pptx file. The old .ppt format is not supported.",
      PICK_SMALLER_FILE: "Choose a file of 20 MB or less.",
      PICK_IMAGE: "Choose a PNG, JPEG or WebP image.",
      ACTION_FAILED: "Action failed",
      NO_RESULT: "No result was received.",
    },
  },
};

/** A locale that starts with "ko" reads Korean; anything else, or none, reads English. */
export const readLocale = (value) =>
  typeof value === "string" && value.trim().toLowerCase().startsWith("ko")
    ? "ko"
    : "en";

const lookup = (table, key) =>
  key.split(".").reduce((node, part) => node?.[part], table);
const interpolate = (template, vars) =>
  template.replace(/\{\{(\w+)\}\}/gu, (_, name) => String(vars[name] ?? ""));

/** One sentence of the table for `locale` (English when the key is missing in it). */
export function format(locale, key, vars = {}) {
  let template = lookup(COPY[locale] ?? COPY.en, key) ?? lookup(COPY.en, key);
  if (template && typeof template === "object")
    template = vars.n === 1 ? template.one : template.other;
  return typeof template === "string" ? interpolate(template, vars) : key;
}

/** Does `key` exist as a sentence (not a group) in the English table? */
export const hasCopy = (key) => typeof lookup(COPY.en, key) === "string";
