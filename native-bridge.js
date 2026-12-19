/* ============================================================================
   교대일정 매처 (ShiftMatcher) — 네이티브 브리지
   ----------------------------------------------------------------------------
   이 파일은 앱(Android/iOS, Capacitor)에서만 동작합니다.
   브라우저에서 열면 Capacitor 객체가 없으므로 조용히 아무것도 하지 않습니다.

   1) AD_CONFIG     — 하단 AdMob 배너 광고 (지금은 구글 공식 '테스트 광고' ID)
   2) 로컬 알림     — 매일 밤 8시 "내일 근무" 알림 (App Store 4.2 대응 네이티브 기능)
   3) 공유          — '내 링크' 누르면 OS 공유 시트
   4) 햅틱          — 근무 톡톡 찍을 때 가벼운 진동
   5) 딥링크        — 공유 링크를 누르면 앱이 열리며 상대 근무표가 자동 적용
   ========================================================================== */
(function () {
  "use strict";

  /* ────────────────────────────────────────────────────────────────────────
     ① AD_CONFIG — 광고 설정
     ------------------------------------------------------------------------
     아래 두 줄의 광고 단위 ID는 **구글 공식 테스트 ID**입니다.
     지금 상태로 빌드하면 절대 수익이 생기지 않고, 구글 정책 위반도 아닙니다.

     ▶ 실제 수익을 내려면 (앱 출시 직전에 딱 두 가지):
       1. https://admob.google.com 에서 앱 등록 → '배너' 광고 단위 만들기
       2. 아래 androidBannerId / iosBannerId 를 실제 ID로 바꾸고
          isTesting 을 false 로 바꾸기

     ▶ AdMob 앱 ID는 네이티브 설정 파일에 따로 들어갑니다:
       - Android: android/app/src/main/AndroidManifest.xml 의
                  com.google.android.gms.ads.APPLICATION_ID
       - iOS    : ios/App/App/Info.plist 의 GADApplicationIdentifier
       (BUILD_AND_STORE_GUIDE.md '4. AdMob 실제 광고 ID로 교체' 참고)
     ──────────────────────────────────────────────────────────────────────── */
  var AD_CONFIG = {
    // 구글 공식 테스트 배너 (Android: ca-app-pub-3940256099942544/6300978111)
    androidBannerId: "ca-app-pub-3940256099942544/6300978111",
    // 구글 공식 테스트 배너 (iOS: ca-app-pub-3940256099942544/2934735716)
    iosBannerId: "ca-app-pub-3940256099942544/2934735716",
    // 테스트 광고로 요청할지 여부. 실제 ID로 바꾼 뒤 false 로.
    isTesting: true,
    // 광고를 끄고 싶을 때 false
    showBanner: true,
    // 배너와 앱 콘텐츠 사이 여유(px)
    extraGap: 6
  };

  /* ────────────────────────────────────────────────────────────────────────
     ② 알림 / 공유 / 햅틱 / 딥링크 설정
     ──────────────────────────────────────────────────────────────────────── */
  var REMINDER_KEY = "sm_reminder_enabled_v1";
  var REMINDER_LAST_KEY = "sm_reminder_last_scheduled_v1";
  var REMINDER_HOUR = 20;            // 매일 밤 8시
  var REMINDER_ID_BASE = 4100;       // 예약 알림 id 대역 (4100 ~ 4160)
  var REMINDER_DAYS = 56;            // 미리 예약해 둘 일수 (iOS 대기 알림 64개 한도 고려)
  var DEEP_LINK_HOST = "shiftmatcher.app";

  /* ── Capacitor 준비 ───────────────────────────────────────────────────── */
  var Cap = window.Capacitor;
  var isNative = !!(Cap && typeof Cap.isNativePlatform === "function" && Cap.isNativePlatform());
  if (!isNative) return; // 웹/미리보기에서는 아무 것도 하지 않음 (기존 웹 동작 그대로)

  var platform = (typeof Cap.getPlatform === "function" && Cap.getPlatform()) || "web";

  function plugin(name) {
    try {
      return (Cap.Plugins && Cap.Plugins[name]) || null;
    } catch (e) {
      return null;
    }
  }

  var AdMob = plugin("AdMob");
  var LocalNotifications = plugin("LocalNotifications");
  var Share = plugin("Share");
  var Haptics = plugin("Haptics");
  var AppPlugin = plugin("App");

  /* ── 앱 전역 함수 접근 도우미 (index.html 의 인라인 스크립트가 제공) ───── */
  function appToast(msg) {
    try { if (typeof showToast === "function") return showToast(msg); } catch (e) {}
    console.log("[toast]", msg);
  }
  function appMembers() {
    try { return typeof members !== "undefined" ? members : null; } catch (e) { return null; }
  }
  function appSave() { try { if (typeof saveMembers === "function") saveMembers(); } catch (e) {} }
  function appRenderMembers() { try { if (typeof renderMembers === "function") renderMembers(); } catch (e) {} }
  function appRefresh() { try { if (typeof refreshAll === "function") refreshAll(); } catch (e) {} }
  function appSwitchTab(name) { try { if (typeof switchTab === "function") switchTab(name); } catch (e) {} }
  function appShiftFor(member, date) {
    try { if (typeof getShiftFor === "function") return getShiftFor(member, date); } catch (e) {}
    return { code: "", off: false };
  }
  function appEncode(m) {
    try { if (typeof encodeOneMember === "function") return encodeOneMember(m); } catch (e) {}
    return "";
  }
  function appParseLink(raw) {
    try { if (typeof parseShiftSharePayload === "function") return parseShiftSharePayload(raw); } catch (e) {}
    return null;
  }

  /* ── 유틸 ─────────────────────────────────────────────────────────────── */
  var WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
  function ymd(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function label(ymdStr) {
    var p = String(ymdStr || "").split("-");
    return p.length === 3 ? p[1] + "/" + p[2] : ymdStr;
  }

  /* ======================================================================
     ① 하단 배너 광고 (AdMob)
     배너는 웹뷰 위에 네이티브 뷰로 뜨기 때문에, CSS 로 하단 여백을
     실제 배너 높이만큼 미리 비워 둬야 달력 칸을 가리지 않습니다.
     ====================================================================== */
  function setAdHeight(px) {
    var h = Math.max(0, Math.round(px || 0));
    document.documentElement.style.setProperty("--ad-banner-h", h + "px");
  }

  function initBanner() {
    if (!AD_CONFIG.showBanner || !AdMob) return;
    var adId = platform === "ios" ? AD_CONFIG.iosBannerId : AD_CONFIG.androidBannerId;

    // 배너 크기가 정해지면 그때마다 하단 여백을 다시 계산
    try {
      AdMob.addListener("bannerAdSizeChanged", function (size) {
        var h = size && size.height ? size.height : 0;
        setAdHeight(h ? h + AD_CONFIG.extraGap : 0);
      });
    } catch (e) {}

    // SDK 초기화가 끝난 다음에 배너를 요청한다
    var ready;
    try {
      ready = AdMob.initialize({ initializeForTesting: AD_CONFIG.isTesting });
    } catch (e) {
      ready = Promise.resolve();
    }

    Promise.resolve(ready).catch(function () {}).then(function () {
      return AdMob.showBanner({
        adId: adId,
        adSize: "ADAPTIVE_BANNER",
        position: "BOTTOM_CENTER",
        margin: 0,
        isTesting: AD_CONFIG.isTesting
      });
    }).then(function () {
      // 로드 직후 실제 높이를 확인 (아직 0이면 기본 56 유지)
      return AdMob.getBannerSize();
    }).then(function (size) {
      var h = size && size.height ? size.height : 0;
      setAdHeight((h || 56) + AD_CONFIG.extraGap);
    }).catch(function () {
      // 광고 로드 실패 → 여백을 남기지 않고 콘텐츠를 꽉 채운다
      setAdHeight(0);
    });

    // 광고 클릭 후 앱으로 돌아왔을 때 배너를 다시 붙여 준다
    if (AppPlugin && AppPlugin.addListener) {
      AppPlugin.addListener("appStateChange", function (state) {
        if (state && state.isActive && AdMob && AdMob.resumeBanner) {
          AdMob.resumeBanner().catch(function () {});
        }
      });
    }
  }

  /* ======================================================================
     ② 로컬 알림 — "내일 근무 알림 (매일 밤 8시)"
     하루치 반복 알림은 내용(내일 근무형태)을 매일 바꿀 수 없으므로,
     앞으로 56일치를 날짜별로 미리 예약하고 앱을 열 때마다 연장합니다.
     ====================================================================== */
  function reminderOn() {
    try { return localStorage.getItem(REMINDER_KEY) === "1"; } catch (e) { return false; }
  }

  function reminderIds() {
    var out = [];
    for (var i = 0; i < REMINDER_DAYS + 2; i++) out.push({ id: REMINDER_ID_BASE + i });
    return out;
  }

  function bodyForTomorrow(dayDate) {
    var me = appMembers() && appMembers()[0];
    if (!me) return "내일 근무를 확인해 보세요.";
    var s = appShiftFor(me, dayDate);
    var when = "내일(" + label(ymd(dayDate)) + " " + WEEKDAY[dayDate.getDay()] + ")";
    if (s && s.off) return when + "은 휴무예요. 푹 쉬세요 🌿";
    var code = (s && s.code) ? s.code : "근무";
    return when + "은 '" + code + "' 근무가 있어요. 미리 준비하세요 💪";
  }

  function buildReminderNotifications() {
    var list = [];
    var now = new Date();
    for (var i = 0; i < REMINDER_DAYS; i++) {
      var fireAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, REMINDER_HOUR, 0, 0, 0);
      if (fireAt.getTime() <= now.getTime()) continue;           // 오늘 8시가 이미 지났으면 내일부터
      var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i + 1, 0, 0, 0, 0);
      var n = {
        id: REMINDER_ID_BASE + list.length,
        title: "🌙 내일 근무 알림",
        body: bodyForTomorrow(tomorrow),
        largeBody: bodyForTomorrow(tomorrow),
        summaryText: "교대일정 매처",
        // 정확 알람(AlarmManager.setExact)을 쓰지 않는다.
        // Android 12+ 에서는 '알람 및 리마인더' 시스템 설정 화면을 띄우고,
        // 거부되면 예약이 흔들리기 때문. 일반 알림으로 몇 분 안에 도착한다.
        isExactNotification: false,
        schedule: { at: fireAt, allowWhileIdle: true }
      };
      if (platform === "android") n.channelId = "shift-reminder";
      list.push(n);
      if (list.length >= REMINDER_DAYS) break;
    }
    return list;
  }

  function ensureChannel() {
    if (!LocalNotifications || platform !== "android" || !LocalNotifications.createChannel) return Promise.resolve();
    return LocalNotifications.createChannel({
      id: "shift-reminder",
      name: "내일 근무 알림",
      description: "매일 밤 8시에 내일 근무·휴무를 알려 줍니다",
      importance: 4,
      visibility: 1,
      lights: true,
      vibration: true
    }).catch(function () {});
  }

  function scheduleReminders(opts) {
    opts = opts || {};
    if (!LocalNotifications) {
      if (!opts.silent) appToast("이 기기에서는 알림을 쓸 수 없어요");
      return Promise.resolve(false);
    }
    return LocalNotifications.requestPermissions().then(function (perm) {
      if (!perm || perm.display !== "granted") {
        if (!opts.silent) appToast("설정에서 알림을 허용해 주세요");
        return false;
      }
      return ensureChannel()
        .then(function () { return LocalNotifications.cancel({ notifications: reminderIds() }).catch(function () {}); })
        .then(function () {
          var list = buildReminderNotifications();
          if (!list.length) return false;
          return LocalNotifications.schedule({ notifications: list }).then(function () { return list.length; });
        })
        .then(function (count) {
          try {
            localStorage.setItem(REMINDER_LAST_KEY, String(Date.now()));
            if (count) localStorage.setItem(REMINDER_KEY, "1");
          } catch (e) {}
          updateReminderUI(count || 0);
          if (!opts.silent && count) appToast("매일 밤 8시 알림을 켰어요 (" + count + "일 예약)");
          return !!count;
        });
    }).catch(function () {
      if (!opts.silent) appToast("알림 예약에 실패했어요. 잠시 후 다시 시도해 주세요");
      return false;
    });
  }

  function cancelReminders(opts) {
    opts = opts || {};
    if (!LocalNotifications) return Promise.resolve();
    return LocalNotifications.cancel({ notifications: reminderIds() }).then(function () {
      try { localStorage.setItem(REMINDER_KEY, "0"); } catch (e) {}
      updateReminderUI(0);
      if (!opts.silent) appToast("내일 근무 알림을 껐어요");
    }).catch(function () {});
  }

  function updateReminderUI(count) {
    var btn = document.getElementById("notifToggle");
    var sub = document.getElementById("notifSub");
    if (!btn) return;
    var on = reminderOn() && (!count || count > 0);
    btn.setAttribute("aria-checked", on ? "true" : "false");
    btn.setAttribute("aria-label", on ? "내일 근무 알림 끄기" : "내일 근무 알림 켜기");
    if (sub) {
      sub.textContent = on
        ? "켜짐 · 매일 20:00" + (count ? " (" + count + "일 예약)" : "")
        : "매일 20:00에 내일 근무·휴무를 알려드려요";
    }
  }

  function initReminder() {
    var row = document.getElementById("notifRow");
    var btn = document.getElementById("notifToggle");
    if (!row || !btn) return;      // 구버전 HTML 방어
    row.classList.remove("hide");
    updateReminderUI(0);
    if (reminderOn()) scheduleReminders({ silent: true }); // 연장 예약

    btn.addEventListener("click", function () {
      if (reminderOn()) cancelReminders();
      else scheduleReminders();
      if (Haptics) Haptics.impact({ style: "LIGHT" }).catch(function () {});
    });

    // 앱을 다시 열 때 12시간에 한 번 예약 연장 (56일 창을 계속 밀어 준다)
    if (AppPlugin && AppPlugin.addListener) {
      AppPlugin.addListener("appStateChange", function (state) {
        if (!state || !state.isActive || !reminderOn()) return;
        var last = Number((function () { try { return localStorage.getItem(REMINDER_LAST_KEY) || "0"; } catch (e) { return "0"; } })());
        if (Date.now() - last > 12 * 60 * 60 * 1000) scheduleReminders({ silent: true });
      });
    }
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible" || !reminderOn()) return;
      var last = Number((function () { try { return localStorage.getItem(REMINDER_LAST_KEY) || "0"; } catch (e) { return "0"; } })());
      if (Date.now() - last > 12 * 60 * 60 * 1000) scheduleReminders({ silent: true });
    });
  }

  /* ======================================================================
     ③ 공유 — '내 링크' / '내 링크 복사' 를 OS 공유 시트로
     (웹에서는 기존처럼 링크 박스 + 복사 동작을 그대로 쓴다)
     ====================================================================== */
  function openShareSheet() {
    var list = appMembers();
    var me = list && list[0];
    if (!me) return;
    var link = appEncode(me);
    if (!link) return;

    // 링크 박스도 함께 보여 줘서, 공유 시트를 닫아도 복사할 수 있게 한다
    var wrap = document.getElementById("myLinkBoxWrap");
    var out = document.getElementById("myLinkOut");
    if (wrap && out) {
      wrap.classList.remove("hide");
      out.value = link;
    }

    var message = (me.name || "내") + " 님의 근무표예요.\n아래 링크를 누르면 교대일정 매처에서 바로 적용됩니다.\n" + link;

    if (Share && Share.share) {
      Share.share({
        title: "교대일정 매처 · 내 근무 링크",
        text: message,
        url: link,
        dialogTitle: "내 근무 링크 공유"
      }).catch(function () {
        // 사용자가 공유 시트를 닫은 경우 → 조용히 넘어감 (링크 박스는 열려 있음)
      });
      return;
    }
    // 공유 플러그인이 없으면 클립보드로
    try { navigator.clipboard.writeText(link); } catch (e) {}
    appToast("링크를 복사했어요");
  }

  function initShare() {
    ["btnShare", "btnMyCopyLink"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.textContent = id === "btnShare" ? "내 링크 공유" : "내 링크";
    });
    document.addEventListener("click", function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest("#btnShare, #btnMyCopyLink") : null;
      if (!el) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      openShareSheet();
      if (Haptics) Haptics.impact({ style: "LIGHT" }).catch(function () {});
    }, true);
  }

  /* ======================================================================
     ④ 햅틱 — 근무 버튼을 톡톡 찍을 때 가벼운 진동
     ====================================================================== */
  function initHaptics() {
    if (!Haptics) return;
    document.addEventListener("click", function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest(".shift-btn") : null;
      if (!el) return;
      Haptics.impact({ style: "LIGHT" }).catch(function () {});
    }, true);
  }

  /* ======================================================================
     ⑤ 딥링크 — 공유 링크로 앱이 열리면 상대 근무표를 자동으로 넣는다
        지원 형식:
          https://hyunmyung7728-alt.github.io/shift-matcher/#<payload>  (앱 밖에서는 웹앱이 직접 불러온다)
          https://shiftmatcher.app/s/#<payload>  (예전에 복사된 링크 — 하위 호환)
          shiftmatcher://s/#<payload>
     ====================================================================== */
  function importMemberFromUrl(url) {
    if (!url) return false;
    /* 웹앱(index.html)과 같은 규칙의 함수를 먼저 쓴다 — 같은 이름은 갱신, 없으면 새 구성원으로 추가, 내 근무(0번)는 건드리지 않는다 */
    try {
      if (typeof importSharedLinkFromUrl === "function") return importSharedLinkFromUrl(url);
    } catch (e) {}
    var parsed = appParseLink(url);
    if (!parsed || parsed.v !== 1 || !parsed.m) return false;

    var list = appMembers();
    if (!list) return false;

    var inc = parsed.m;
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].name || "") === String(inc.name || "") && inc.name) { idx = i; break; }
    }
    if (idx < 0) {
      if (list.length < 10) {
        list.push({
          id: "m" + Date.now(),
          name: inc.name || ("구성원 " + (list.length + 1)),
          companyId: inc.companyId || "basic_4_2",
          companyName: inc.companyName || "직접 입력",
          team: inc.team || "",
          start: inc.start || "2026-12-01",
          pat: inc.pat || "주,주,야,야,휴,휴",
          overrides: {}
        });
        idx = list.length - 1;
      } else {
        idx = list.length - 1; // 10명이 꽉 찼으면 마지막 칸을 교체
      }
    }
    var m = list[idx];
    m.name = inc.name || m.name;
    m.companyId = inc.companyId || m.companyId;
    m.companyName = inc.companyName || m.companyName;
    m.team = inc.team || "";
    m.start = inc.start || m.start;
    m.pat = inc.pat || m.pat;
    m.overrides = inc.overrides || {};

    appSave();
    appRenderMembers();
    appRefresh();
    appSwitchTab("members");
    appToast("'" + m.name + "' 님의 근무표를 불러왔어요!");
    if (Haptics) Haptics.impact({ style: "MEDIUM" }).catch(function () {});
    return true;
  }

  function initDeepLinks() {
    if (!AppPlugin) return;
    if (AppPlugin.addListener) {
      AppPlugin.addListener("appUrlOpen", function (data) {
        if (data && data.url) importMemberFromUrl(data.url);
      });
    }
    if (AppPlugin.getLaunchUrl) {
      AppPlugin.getLaunchUrl().then(function (data) {
        if (data && data.url) importMemberFromUrl(data.url);
      }).catch(function () {});
    }
  }

  /* ======================================================================
     부팅
     ====================================================================== */
  function boot() {
    try { initBanner(); } catch (e) {}
    try { initReminder(); } catch (e) {}
    try { initShare(); } catch (e) {}
    try { initHaptics(); } catch (e) {}
    try { initDeepLinks(); } catch (e) {}
    // 안전 여백 최소값 (배너가 아직 안 뜬 상태에서도 상태바 아래에서 시작)
    document.documentElement.classList.add("is-native");

    // 디버깅 · 자동 검증용 핸들 (앱 동작에는 영향 없음)
    window.__smBridge = {
      platform: platform,
      AD_CONFIG: AD_CONFIG,
      importMemberFromUrl: importMemberFromUrl,
      scheduleReminders: scheduleReminders,
      cancelReminders: cancelReminders,
      reminderOn: reminderOn
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
