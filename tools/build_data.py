"""把農業部「動物認領養」開放資料轉成網頁用的 src/data.js。

用法：python tools/build_data.py 下載的.json 資料日期(YYYY/MM/DD)
下載：https://data.gov.tw/dataset/85903 （政府資料開放授權條款－第1版）
"""
import collections
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PHOTO = 'https://www.pet.gov.tw/upload/pic/'
SIZE = {'SMALL': 0, 'MEDIUM': 1, 'BIG': 2}
# 備註裡的手機號碼不放進網頁
MOBILE = re.compile(r'(?<!\d)09\d{2}[- ]?\d{3}[- ]?\d{3}(?!\d)')
AGE = {'CHILD': 0, 'ADULT': 1}
# 農業部公告的禁止飼養犬種與危險性犬隻，其餘品種不寫進資料檔
LISTED = ('比特', '史大佛', '惡霸', '土佐', '紐波利頓', '杜告', '菲勒', '獒')


def main(path, date):
    raw = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    rows = [r for r in raw if r['animal_kind'] in ('狗', '貓') and r.get('animal_status', 'OPEN') == 'OPEN']
    shelters, colours = {}, collections.Counter(r['animal_colour'].strip() for r in rows)
    colour_list = [c for c, _ in colours.most_common()]
    colour_id = {c: i for i, c in enumerate(colour_list)}
    out = []
    for r in sorted(rows, key=lambda r: (r['shelter_name'], r['animal_id'])):
        name = r['shelter_name']
        if name not in shelters:
            shelters[name] = [len(shelters), name, r['shelter_address'].strip(), r['shelter_tel'].strip()]
        photo = r.get('album_file') or ''
        if photo.startswith(PHOTO):
            photo = photo[len(PHOTO):]
        out.append([
            r['animal_id'], r['animal_subid'], shelters[name][0], 0 if r['animal_kind'] == '狗' else 1,
            r['animal_sex'], SIZE.get(r['animal_bodytype'], 1), colour_id[r['animal_colour'].strip()],
            AGE.get(r['animal_age'], -1), r['animal_sterilization'], r['animal_createtime'],
            MOBILE.sub('09********', ' '.join(r['animal_remark'].split())), photo,
        ])
        breed = r.get('animal_Variety', '').strip()
        if any(w in breed for w in LISTED) and '惠比特' not in breed:
            out[-1].append(breed)
    data = {
        'date': date, 'photoBase': PHOTO, 'source': '農業部「動物認領養」開放資料',
        'url': 'https://data.gov.tw/dataset/85903', 'license': '政府資料開放授權條款－第1版',
        'shelters': [s[1:] for s in sorted(shelters.values())], 'colours': colour_list, 'rows': out,
    }
    body = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
    js = ('// 由 tools/build_data.py 產生：' + data['source'] + '，資料日期 ' + date + '，' + data['license'] + '\n'
          '(function (root) {\n  const DATA = ' + body + ';\n'
          '  if (typeof module !== "undefined" && module.exports) module.exports = DATA;\n'
          '  else root.ShelterData = DATA;\n})(typeof window !== "undefined" ? window : globalThis);\n')
    (ROOT / 'src' / 'data.js').write_text(js, encoding='utf-8')
    print(len(out), 'animals', len(shelters), 'shelters', len(js) // 1024, 'KB')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
