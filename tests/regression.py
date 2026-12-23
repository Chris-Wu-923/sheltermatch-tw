# 瀏覽器流程測試：媒合、觀察、貓的防墜規則、面談單、認養介紹、概況、手機版
# 執行：python tests/regression.py（需要 playwright 與 Chrome）
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
results = []


def check(name, passed, detail=''):
    print('PASS' if passed else 'FAIL', name, str(detail)[:80])
    results.append(bool(passed))


with sync_playwright() as driver:
    browser = driver.chromium.launch(channel='chrome')
    page = browser.new_page(viewport={'width': 1280, 'height': 720})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('http**/*', lambda route: route.abort())  # 不連網也能操作
    page.goto((root / 'index.html').as_uri())
    page.evaluate('localStorage.clear()')
    page.reload()
    page.wait_for_selector('.item')

    check('預設收容所是中和', page.input_value('#shelter') == '新北市中和區公立動物之家')
    ready = page.inner_text('.group.ready')
    check('溫拿在可以約見面', '溫拿' in ready)
    page.click('.item[data-id="35573"]')
    check('備註標出依據原文', page.locator('#detail .remark mark').count() >= 2, page.locator('#detail .remark mark').all_inner_texts())
    tags = page.inner_text('#detail .tags-table')
    check('讀出親人與穩定溫和', '親人' in tags and '穩定溫和' in tags)
    check('顯示必放警語', '不能取代獸醫師' in page.inner_text('#detail'))

    page.click('nav button[data-tab="wait"]')
    page.click('.tile[data-id="35605"]')
    check('沒有紀錄的個體另成一組', page.inner_text('#detail .badge') == '還沒有個性紀錄')
    page.fill('#obsText', '走得很穩，看到人會搖尾巴，跟隔壁的狗處得好')
    page.click('#obsBtn')
    check('加入觀察後可以約見面', page.inner_text('#detail .badge') == '可以約見面', page.inner_text('#detail .badge'))

    page.select_option('#shelter', '苗栗縣動物保護教育園區')
    page.click('.seg[data-key="species"] button[data-v="cat"]')
    check('沒裝紗窗的高樓不推薦貓', page.locator('.group.blocked').count() == 1 and page.locator('.group.ready').count() == 0)
    page.click('input[data-key="net"]')
    check('裝紗窗後名單打開', page.locator('.group.ready').count() == 1 and page.locator('.group.blocked').count() == 0)

    page.select_option('#shelter', '新北市中和區公立動物之家')
    page.click('.seg[data-key="species"] button[data-v="dog"]')
    page.click('.item[data-id="35573"]')
    page.click('#sheetBtn')
    page.fill('#meetDate', '2027-02-17')
    sheet = page.inner_text('#dlg')
    check('面談單有問題與回家安排', '面談時要問' in sheet and '回家第 1 週' in sheet)
    check('面談單核對認養人資格與登記', '第 33 條之 1' in sheet and '滿 18 歲' in sheet and '115 年 1 月 1 日' in sheet)
    page.fill('#handover', '2027-02-17')
    check('排出認養後追蹤日期', '第 180 天 2027/08/16' in page.inner_text('#follow'), page.inner_text('#follow'))
    page.click('#dlg [data-close]')
    page.click('#introBtn')
    intro = page.input_value('#introText')
    check('認養介紹含收容所電話', '02-86685547' in intro, intro)
    page.click('#dlg [data-close]')

    page.click('nav button[data-tab="stat"]')
    kpis = page.inner_text('.kpis')
    check('概況顯示中和的隻數', '223' in kpis, kpis.replace('\n', ' '))
    check('概況列出優先補紀錄', page.locator('.priority:not(.notes) tr').count() == 9)

    check('概況列出要更新的備註', page.locator('.notes tr').count() >= 2, page.locator('.notes tr').count())
    page.evaluate("ShelterApp.state.shelter='臺北市動物之家';ShelterApp.render()")
    check('臺北市的過期協尋備註有列出', '已過' in page.inner_text('.notes'))
    pit = page.evaluate("ShelterMatch.decode(ShelterData).find(a=>a.breed==='比特犬'&&a.shelterName.includes('新店')).id")
    page.evaluate("id=>{ShelterApp.state.shelter='新北市新店區公立動物之家';ShelterApp.select(id)}", pit)
    check('比特犬標示不能辦認養、不給面談單', page.inner_text('#detail .badge') == '目前不能辦認養' and page.locator('#sheetBtn').count() == 0)

    phone = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    phone.on('pageerror', lambda e: errors.append(str(e)))
    phone.route('http**/*', lambda route: route.abort())
    phone.goto((root / 'index.html').as_uri())
    phone.wait_for_selector('.item')
    check('手機版沒有橫向捲動', phone.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0)
    check('沒有 JavaScript 錯誤', not errors, errors)
    browser.close()

assert all(results), '有項目沒通過'
