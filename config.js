// 음성1공장 앱 설정 (make_site.py 가 만든다. apiUrl 만 직접 넣고, 나머지는 make_site.py 의 SITES 를 고친 뒤 다시 돌린다)
window.APP_CONFIG = {
  apiUrl: "https://script.google.com/macros/s/AKfycbzIG2QVQ8ikZvl5LdfE6yZHNzfWtZySnXeTBfADnOhYpMnV4KXLBXnSsyY1pSGIPovt/exec",
  site: {"id": "ys1", "ns": "ys1:", "name": "음성1공장", "sheet": "음성1공장", "title": "음성1공장 원자재 실사", "wipTitle": "음성1공장 재공품 집계", "wipPrint": "음성1공장 재공품", "accent": "#0f7b6c", "firstMonth": "2026-12", "locs": [{"key": "I", "name": "야적장"}, {"key": "YT", "name": "태흥"}, {"key": "YA", "name": "태흥추가"}, {"key": "YU", "name": "유일"}, {"key": "YK", "name": "티케이폼"}], "verSkip": ["I"], "wipDefault": false, "wip": {"loc": {"WYT": "태흥", "WYA": "태흥추가", "WYU": "유일", "WYK": "티케이폼", "WX": "공장 밖"}, "inner": ["WYT", "WYA", "WYU", "WYK"], "sumCols": [["WYT", "태흥"], ["WYA", "태흥추가"], ["WYU", "유일"], ["WYK", "티케이폼"]], "nsSecs": [["WYT", "태흥"], ["WYA", "태흥추가"], ["WYU", "유일"], ["WYK", "티케이폼"]], "nsExport": null}},
};
