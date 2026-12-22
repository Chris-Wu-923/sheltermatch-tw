from pathlib import Path
from playwright.sync_api import sync_playwright
import json
root=Path(__file__).resolve().parents[1]
results=[]
def check(key,actual,passed):
 print("PASS" if passed else "FAIL",key,str(actual)[:65])
 results.append(bool(passed))
def txt(id):return page.locator('#'+id).text_content()
def fill(id,v):page.locator('#'+id).fill(v)
def click(id):page.locator('#'+id).click()
def load():
 page.goto((root/'index.html').as_uri())
 page.set_default_timeout(2000)
def stable():
 load()
 page.locator('#scenarioTabs button').last.click()
def day(d,u):
 fill('newDrinkMl',d)
 fill('newUrineCount',u)
 click('addDayBtn')
def note(t):
 fill('note',t)
 click('infer')
with sync_playwright() as driver:
 browser=driver.chromium.launch(channel="chrome",args=['--disable-gpu'])
 page=browser.new_page()
 page.route("http**/*",lambda route:route.abort())
 page.on("pageerror",lambda e:check('JS',e,False))
 load()
 for s in ['咬人','低吼','嘎嘰嘎嘰','']:
  note(s)
  out=txt('risk')+txt('scores')
  check(s,out,'暫停' in out and '100' not in out and '複核' in (out+txt('advice')))
 note('獨處時安靜休息')
 check('正常',txt('risk'),'可面談' in txt('risk'))
 check('虛構',None,'虛構' in page.inner_text('body'))
 browser.close()
assert all(results), results
