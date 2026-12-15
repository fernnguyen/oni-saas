#!/usr/bin/env python3
"""
Gắn ô giữ chỗ (docxtemplater) vào mẫu tờ khai chính thức trong
apps/web/public/templates. Chạy một lần sau khi thay file mẫu mới tải từ
văn bản gốc (01/CNKD theo TT 50/2026, 01/TKN-CNKD theo TT 89/2026):

    python3 apps/web/scripts/patch-tax-templates.py

Script chỉ sửa ô và chuỗi đã biết, giữ nguyên bố cục mẫu. Ô số dùng đúng font
và cỡ chữ của bảng trong mẫu. Tên ô giữ chỗ khớp với buildCnkdTemplateData /
buildTknTemplateData trong apps/web/lib/taxDeclarations.ts.
"""
import re
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

TEMPLATES = Path(__file__).resolve().parent.parent / 'public' / 'templates'

# Thứ tự cột số trên mỗi dòng ngành của mục A, Mẫu 01/CNKD (sau STT, nhóm ngành, mã).
CNKD_COLUMNS = ['rev', 'vat_free', 'vat_zero', 'vat', 'pit_rev', 'pit_ded', 'pit']
CNKD_ROWS = {  # chữ đầu ô "Nhóm ngành nghề" ở khối I.1 -> mã nhóm
    'Phân phối, cung cấp hàng hóa': 'pp',
    'Dịch vụ, xây dựng không bao thầu': 'dv',
    'Hoạt động cho thuê tài sản': 'ct',
    'Sản xuất, vận tải, dịch vụ có gắn': 'sx',
    'Hoạt động cung cấp sản phẩm nội dung': 'nds',
    'Hoạt động kinh doanh khác': 'k',
}

# Cột số của mục A rất hẹp: 7,5pt và lề ô 0,5mm để số 9–11 chữ số nằm trên một dòng.
CNKD_RPR = ('<w:rPr><w:rFonts w:ascii="Arial" w:cs="Arial" w:eastAsia="Arial" w:hAnsi="Arial"/>'
            '<w:color w:val="000000"/><w:sz w:val="15"/><w:szCs w:val="15"/></w:rPr>')
# Ô giữ chỗ nằm trong câu chữ (tên, mã số thuế, kỳ…) giữ cỡ chữ 10pt của mẫu.
CNKD_TEXT_RPR = CNKD_RPR.replace('w:val="15"', 'w:val="20"')
TIGHT_MARGINS = '<w:tcMar><w:left w:w="20" w:type="dxa"/><w:right w:w="20" w:type="dxa"/></w:tcMar>'
CNKD_RPR_BOLD = CNKD_RPR.replace('<w:color', '<w:b/><w:bCs/><w:color')
TKN_RPR = '<w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>'


def text_of(xml):
    return ''.join(re.findall(r'<w:t(?: [^>]*)?>([^<]*)</w:t>', xml))


def cells_of(row):
    return re.findall(r'<w:tc>.*?</w:tc>', row, re.S)


def fill_cell(cell, placeholder, rpr):
    """Thay nội dung ô bằng một đoạn căn phải chứa ô giữ chỗ, giữ tcPr."""
    tcpr = re.search(r'<w:tcPr>.*?</w:tcPr>|<w:tcPr/>', cell, re.S)
    tcpr_xml = tcpr.group(0) if tcpr else '<w:tcPr/>'
    if '<w:tcMar>' not in tcpr_xml:
        tcpr_xml = (tcpr_xml.replace('<w:tcPr/>', f'<w:tcPr>{TIGHT_MARGINS}</w:tcPr>')
                    if tcpr_xml == '<w:tcPr/>'
                    else re.sub(r'(<w:vAlign[^>]*/>|</w:tcPr>)', TIGHT_MARGINS + r'\1', tcpr_xml, count=1))
    para = ('<w:p><w:pPr><w:spacing w:before="60" w:after="60" w:line="240" w:lineRule="auto"/>'
            '<w:ind w:left="0" w:right="0"/>'
            f'<w:jc w:val="right"/></w:pPr><w:r>{rpr}'
            f'<w:t xml:space="preserve">{placeholder}</w:t></w:r></w:p>')
    return f'<w:tc>{tcpr_xml}{para}</w:tc>'


def replace_cells(row, start, placeholders, rpr):
    cells = cells_of(row)
    for offset, placeholder in enumerate(placeholders):
        index = start + offset
        if placeholder is None or index >= len(cells):
            continue
        new = fill_cell(cells[index], placeholder, rpr)
        row = row.replace(cells[index], new, 1)
        cells[index] = new
    return row


def replace_text(xml, old, new, count=1):
    found = xml.count(old)
    if found < count:
        raise SystemExit(f'Không thấy chuỗi cần thay: {old!r}')
    return xml.replace(old, new, count)


def restyle_placeholder_runs(xml, rpr):
    """Các run giữ chỗ cũ có cỡ chữ 7pt (sz 14): đổi về kiểu chữ của mẫu."""
    return re.sub(
        r'<w:rPr>(?:<w:rtl w:val="0"/>)?<w:sz w:val="14"/><w:szCs w:val="14"/></w:rPr>(<w:t[^>]*>[^<]*\{)',
        rpr + r'\1',
        xml,
    )


def patch_cnkd(xml):
    xml = restyle_placeholder_runs(xml, CNKD_TEXT_RPR)
    tables = re.findall(r'<w:tbl>.*?</w:tbl>', xml, re.S)
    table = next(t for t in tables if 'Trụ sở kinh doanh' in text_of(t) and 'Mã chỉ tiêu' in text_of(t))
    new_table = table
    rows = re.findall(r'<w:tr[ >].*?</w:tr>', table, re.S)
    in_head_office = False
    for row in rows:
        cells = cells_of(row)
        texts = [text_of(c) for c in cells]
        if texts and texts[0] == '1' and len(texts) > 1 and texts[1].startswith('Trụ sở kinh doanh'):
            in_head_office = True
            continue
        if texts and texts[0] == '2':
            in_head_office = False
        new_row = row
        if in_head_office and len(cells) >= 10:
            key = next((k for p, k in CNKD_ROWS.items() if texts[1].startswith(p)), None)
            if key:
                new_row = replace_cells(row, 3, [f'{{{key}_{c}}}' for c in CNKD_COLUMNS], CNKD_RPR)
        elif texts and texts[0] == 'IV' and len(cells) >= 10:
            new_row = replace_cells(row, 3, [f'{{sum_{c}}}' for c in CNKD_COLUMNS], CNKD_RPR_BOLD)
        elif texts and texts[0] == 'V' and len(cells) >= 10:
            new_row = replace_cells(row, 3, [None, None, None, '{exempt_vat}', None, None, '{exempt_pit}'], CNKD_RPR)
        elif texts and texts[0] == 'VI' and len(cells) >= 10:
            new_row = replace_cells(row, 3, [None, None, None, '{due_vat}', None, None, '{due_pit}'], CNKD_RPR_BOLD)
        new_table = new_table.replace(row, new_row, 1)
    xml = xml.replace(table, new_table, 1)

    xml = replace_text(xml, '□ Hộ kinh doanh, cá nhân kinh doanh thuộc đối tượng nộp thuế TNCN trên doanh thu',
                       '{cb_pit_revenue} Hộ kinh doanh, cá nhân kinh doanh thuộc đối tượng nộp thuế TNCN trên doanh thu')
    xml = replace_text(xml, '□ Hộ kinh doanh, cá nhân kinh doanh thuộc đối tượng nộp thuế TNCN trên thu nhập',
                       '{cb_pit_income} Hộ kinh doanh, cá nhân kinh doanh thuộc đối tượng nộp thuế TNCN trên thu nhập')
    xml = replace_text(xml, ' Lần đầu: □', ' Lần đầu: {cb_first}')
    xml = replace_text(xml, 'Bạn còn được tiếp tục trừ…. đồng', 'Bạn còn được tiếp tục trừ {remaining_deduction} đồng')
    xml = replace_text(xml, '………., ngày ... tháng ... năm ..…..',
                       '{sign_place}, ngày {sign_day} tháng {sign_month} năm {sign_year}')
    return xml


def patch_tkn(xml):
    xml = restyle_placeholder_runs(xml, TKN_RPR)
    xml = replace_text(xml, '□ Hộ kinh doanh, cá nhân kinh doanh có doanh thu năm từ 01 tỷ đồng trở xuống</w:t>',
                       '{cb_under_threshold} Hộ kinh doanh, cá nhân kinh doanh có doanh thu năm từ 01 tỷ đồng trở xuống</w:t>')
    xml = replace_text(xml, '□ Hộ kinh doanh, cá nhân kinh doanh mới ra kinh doanh',
                       '{cb_new_business} Hộ kinh doanh, cá nhân kinh doanh mới ra kinh doanh')
    xml = replace_text(xml, ' Lần đầu: □', ' Lần đầu: {cb_first}')
    # Chữ trong template có thể ở dạng Unicode tổ hợp, nên thay theo mã chỉ tiêu.
    for code, placeholder in (('[01b]', '{tax_h1_year}'), ('[01c]', '{tax_h2_year}')):
        xml, found = re.subn(re.escape(code) + r'([^<]*?)[….\s]+</w:t>', lambda m: f'{code}{m.group(1)} {placeholder}</w:t>', xml, count=1)
        if not found:
            raise SystemExit(f'Không thấy chỉ tiêu {code}')
    xml = replace_text(xml, '....., ngày ..... tháng ....... năm ......',
                       '{sign_place}, ngày {sign_day} tháng {sign_month} năm {sign_year}')
    return xml


def patch(name, fn):
    path = TEMPLATES / name
    with zipfile.ZipFile(path) as source:
        xml = source.read('word/document.xml').decode('utf-8')
        if '{cb_first}' in xml:
            print(f'{name}: đã vá trước đó, bỏ qua')
            return
        new_xml = fn(xml)
        tmp = Path(tempfile.mkstemp(suffix='.docx')[1])
        with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as target:
            for item in source.infolist():
                data = new_xml.encode('utf-8') if item.filename == 'word/document.xml' else source.read(item)
                target.writestr(item, data)
    shutil.move(tmp, path)
    print(f'{name}: đã vá')


if __name__ == '__main__':
    patch('01_CNKD.docx', patch_cnkd)
    patch('01_TKN_CNKD.docx', patch_tkn)
    sys.exit(0)
