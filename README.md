# dsh-session-minimap

> v0.4.0（spec 005 r4，2026-12-20）：每个 session 分别记住 mini map 的 x/y、w/h 与 pinnedTurn（localStorage session-layouts，最多 60 条；无记录 session 沿用全局位置/大小并清 pin；density/collapse 仍全局）；切 session 自动存旧读新，pin 卡随 panel 几何自动定位。卡片紧凑（default 56px；minimal 32/40px，不再按正文高度拉伸）；点 T 后 ↑/↓ 在 begin → start → end 间循环（Esc 退出）；hover/focus 显示左侧 fixed 浮动 tooltip，点块空白/固定把卡片钉在 mini map 外右侧（没空间才回退左侧）；resize 保留。r5 UI 已按 DSH 主题 token 重做（中性灰/蓝、12px 圆角、细边浅阴影）；验证：Node 57/57、Playwright 118/118；真实 DSH r4 已实测通过（自动重启 :61701，default 56px / minimal 32px，键盘 T2 5437→6287→5465→5437→5465，per-session 9/9；见 specs/005-session-minimap-v4/evidence/evidence.md）。

> v0.3.0锛坰pec 004锛?026-12-20锛夛細floating-only 浼氳瘽鍦板浘 + 鍏ㄩ噺 turnOutline 鍘嗗彶 + 瀹夸富浜嬩欢鏃ユ湡/鑰楁椂 + Minimal/Default + 寮洪珮浜?+ 蹇€熷畾浣嶆粦鏉?鎽樺綍鎼滅储銆倂1/v2 浜や粯淇濈暀鍦?`deliverables/002-dsh-session-minimap/v1|v2/`锛屾湭淇敼銆?
涓?DeepSeek Harness Web 浼氳瘽鎻愪緵璇箟鍖?Mini Map锛氭寜姣忎竴杞璇濈殑鐪熷疄楂樺害鐢诲嚭 scope 鍧楋紝**涓婃粦涓嶄涪 history**锛堢敱瀹夸富 `turnOutline` 鎶曞奖鎻愪緵鍏ㄩ噺杞锛夛紝鏈姞杞借疆娆′互铏氱嚎浼扮畻骞跺湪鐐瑰嚮鏃舵寜闇€鍔犺浇锛涙椂闂存潵鑷涓?`session.eventSource` 鐨?turn/start|turn/end 浜嬩欢锛堟绉?epoch锛夛紝tooltip 鏄剧ず `YYYY-MM-DD HH:mm`锛屽潡鍐呮樉绀?`MM-DD HH:mm`锛涙棤瀹夸富鏃堕棿鏃跺洖閫€ DOM `HH:mm`锛屼笉缂栭€犳棩鏈熴€傛渶鍙充晶甯﹀湴鐞?deep sleep/Subagents 鐨勭伆钃濅晶鏍忔槸 DSH 鑷甫 DeepPTC UI锛屼笉鏄湰鎻掍欢锛涙湰鎻掍欢榛樿浠ヤ腑鎬ф祬/娣辫壊娴姩闈㈡澘鏄剧ず鍦ㄤ細璇濆尯鍩熴€?
## 鍔熻兘

| 鑳藉姏 | 璇存槑 |
|---|---|
| 鍏ㄩ噺鍘嗗彶 | `ctx.sessions.binding(id).session.projections.faceOf('turnOutline')` 鈫?瀹屾暣杞锛堜笂闄?5000锛夛紱宸插姞杞界敤鐪熷疄鍑犱綍锛屾湭鍔犺浇浼扮畻锛堣櫄绾匡級锛屼笉棰勫姞杞藉叏閮ㄥ巻鍙?|
| 鎸夐渶鍔犺浇璺宠浆 | 鐐瑰嚮鏈姞杞藉潡涓?涓嬫部锛氫紭鍏?`session.loadThrough(seq)`锛屽惁鍒?澶辫触鍥為€€ `loadOlder()`锛堚墹60 椤点€佽繛缁?2 娆℃棤杩涘睍鍋滄銆佸け璐ユ樉绀恒€屾棤娉曞姞杞借杞巻鍙层€嶏級锛涘彲鍙栨秷 |
| 鐪熷疄鏃ユ湡/鑰楁椂 | `session.eventSource.getSnapshot().entries` 鈫?`foldTurnTimings` 鎶樺彔 `turn/start|turn/end` 鐨?`event.time`锛圲nix epoch ms锛夛紱鍏煎 snapshot.turnTimings 鑻ュ瓨鍦紱DOM 鍥為€€浠?`HH:mm` |
| floating-only | 绉婚櫎宸︿晶 dock 涓?dock 鎸夐挳锛涢粯璁ゆ诞鍔ㄥ湪浼氳瘽鍖哄煙鍐咃紱鍙嫋鍔ㄣ€佸す绱ц鍙ｃ€丒sc 鍙栨秷銆佸弻鍑绘爣棰樻爮澶嶄綅锛涗綅缃瓨 `{mode:'float',x,y}`锛涙棫 left/right 璁板綍杩佺Щ float |
| 瀵嗗害涓ゆ。 | 榛樿 `default`锛圱+鏃堕棿+鍗曡 prompt锛?24px锛? `minimal`锛圱+鏃堕棿锛?80px锛岄殣钘忛瑙堜笌鏍囩锛夛紱鍋忓ソ鎸佷箙鍖栵紱鎶樺彔鎬?148脳40 鏄剧ず `T<active>/<total> 路 <total> 杞甡 |
| 寮洪珮浜?| active 5px 钃濊壊宸︾矖杈?+ 2px 鐜?+ 瀹炶壊鏍囩锛涜鍙?thumb 宸﹀彸 4px 钃濊壊鎷彿 + 娣¤摑濉厖锛汼TART/END 椤?搴曢珮瀵规瘮钃?姗欐潯锛堟殫鑹插叿浣撲护鐗岋級 |
| 瀹氫綅涓庢悳绱?| 搴曢儴宸ュ叿鍖猴細蹇€熷畾浣嶆粦鏉★紙0..N-1锛宨nput 160ms/change 绔嬪嵆锛? 鎼滅储妗嗭紙70ms 闃叉姈銆佸ぇ灏忓啓涓嶆晱鎰熴€佹悳 prompt/response 寮€澶寸粨灏炬憳褰曘€佹渶澶?30 鏉°€丒nter 璺崇涓€鏉°€丒sc/娓呯┖鎸夐挳锛夛紱鐐圭粨鏋滃姞杞藉苟璺宠浆 |
| 鏆楄壊/閫傞厤 | 涓€ф祬/娣变富棰橈紙涓嶄緷璧栧涓荤櫧鑹插彉閲忥級锛?90px 涓嶆孩鍑猴紱鍧?>80 铏氭嫙鍖栵紱200 杞す鍏峰埛鏂扮害 2鈥?ms |
| 鍏煎鍥為€€ | 鏃?`ctx.sessions`/outline 鐨勭幆澧冮€€鍥?v2 鐨?DOM-only 娴嬮噺锛涘涓诲師鐢?turn rail 鍦?outline 鏉ユ簮鏃堕殣钘忥紝DOM-only 閮ㄥ垎鍘嗗彶鏃朵繚鐣?|

## 鎿嶄綔

- **鐐瑰嚮 scope 涓婃部锛堝紑澶达級/ 涓嬫部锛堢粨灏撅級**锛氳烦鍒拌杞捣鐐癸紙鐣?28px锛?缁堢偣锛堢暀 80px锛夛紱鏈姞杞藉垯鍏堝姞杞姐€?- **鎮仠鎴栭敭鐩樿仛鐒?*锛歵ooltip 鏄剧ず杞/鑰楁椂銆乊OU/REPLY 鏃堕棿銆乸rompt/response 鎽樺綍銆?- **搴曢儴婊戞潯**锛氭嫋鍔ㄥ疄鏃惰 `T<n> / N`锛屾敼鍙樺悗璺宠浆锛?*鎼滅储妗?*锛氳緭鍏ュ叧閿瘝杩囨护缁撴灉锛岀偣缁撴灉璺宠浆銆?- **鎷栧姩鏍囬鏍?鎻℃妸**锛氱Щ鍔ㄩ潰鏉匡紱**鍙屽嚮鏍囬鏍?*澶嶄綅锛?*Esc** 鍙栨秷鎷栧姩锛?*宸︿晶鎸夐挳**鎶樺彔/灞曞紑銆?- **瀵嗗害鎸夐挳**锛氶粯璁?鏋佺畝鍒囨崲骞舵寔涔呭寲锛?*鎶樺彔鐘舵€?*鎸佷箙鍖栥€?
## 瀹夎鍒?DSH profile

```powershell
node dsh-session-minimap/scripts/install.mjs --dry-run
node dsh-session-minimap/scripts/install.mjs --profile desktop
node dsh-session-minimap/scripts/install.mjs --profile desktop --uninstall
```

瀹夎鍚?*瀹屽叏閲嶅惎 DeepSeek Harness**锛堝鎴风 bundle 鍦ㄥ惎鍔ㄦ椂鍔犺浇锛夛紝鎵撳紑浠讳竴鏈夎疆娆＄殑浼氳瘽鍗冲彲鐪嬪埌銆屼細璇濆湴鍥俱€嶃€傚綋鍓?desktop profile 鐨?`dsh.profile.bundles` 宸插寘鍚?`dsh-session-minimap`锛堣嫢缂哄け锛岀敤瀹夎鑴氭湰琛ュ洖锛涙彃浠朵笉鍔犺浇浜嬫晠瑙?`docs/INCIDENT-2026-12-20-session-minimap-not-loaded.md`锛夈€?
## 娴嬭瘯

```powershell
cd dsh-session-minimap
node scripts/build-client.mjs
node --test test/*.test.mjs            # 53/53
python test/browser_e2e.py             # 96/96锛涘啓 specs/004-session-minimap-v3/evidence
node test/isolated_dsh_e2e.mjs         # runner 11/11 + UI 31/31锛涚湡瀹?outline/eventSource 鏃ユ湡
node scripts/verify-v3.mjs             # 姝ｅ父閫氳繃
node scripts/verify-v3.mjs --negative  # 鏁呮剰澶辫触搴?exit 1
```

## 闄愬埗涓庢敞鎰?
- 瀹夸富 0.2.2-rc.5 瀹炴祴锛歚session.getSnapshot()` 鏄?SessionSnapshot锛堟棤 `turnTimings`锛夛紝鏃ユ湡鐢?`session.eventSource` 鎶樺彔锛涙湭鏉ュ涓?API 鍙樺寲浼氬洖閫€ DOM `HH:mm`銆俙exports.inject = ['sessions']` 涓虹‖娉ㄥ叆锛坒ixture 鐩存帴璋冪敤 `apply` 浠嶅彲鐢級銆?- 鐪熷疄 DSH 闅旂 E2E 鍙窇浜?2 杞凡鍔犺浇浼氳瘽锛沗loadThrough/loadOlder` 鐨勭湡瀹炲瓨鍦ㄦ€у凡楠岃瘉锛屼絾瀹屾暣鏈姞杞藉垎椤?UI 璺緞涓昏鐢辨祻瑙堝櫒澶瑰叿瑕嗙洊锛坙oadThrough銆佷粎 loadOlder銆佸仠婊炲け璐ワ級銆?- 鎼滅储鍙拡瀵规瘡杞紑澶?缁撳熬鎽樺綍锛坧rompt 200銆乺esponse 240 瀛楃锛夛紝涓嶆槸鍏ㄦ枃妫€绱€?- 鐪熷疄瓒呴暱娴佸紡浼氳瘽鏈仛 profiler 鍩哄噯锛沞ventSource 閲嶆姌鍙犲湪 150ms 闃叉姈涓嬭繘琛屼笖鏈夌晫銆?- 浣嶇疆/瀵嗗害/鎶樺彔鐘舵€佸瓨褰撳墠 origin 鐨?localStorage锛涗笉鏀瑰涓讳晶鏍?鏍峰紡/浼氳瘽鏁版嵁锛屾棤缃戠粶璇锋眰銆?
