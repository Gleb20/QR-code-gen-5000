"""Printable SVG files and BIFF8 workbooks with working relative hyperlinks."""

from io import BytesIO
from struct import pack
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZipFile

import qrcode
import xlwt
from qrcode.image.svg import SvgPathFillImage


def matrix(url):
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=4)
    qr.add_data(url)
    qr.make(fit=True)
    return qr


def svg(url):
    return matrix(url).make_image(image_factory=SvgPathFillImage).to_string()


def png(url):
    qr = matrix(url)
    qr.box_size = max(1, 1024 // (qr.modules_count + 2 * qr.border))
    data = BytesIO()
    qr.make_image(fill_color='black', back_color='white').save(data, format='PNG')
    return data.getvalue()


# MS-XLS 2.4.140 HLink; MS-OSHARED 2.3.7.6 URLMoniker and 2.3.7.8 FileMoniker.
# Native records keep visible cell text intact and bypass HYPERLINK formula string limits.
HLINK_GUID = UUID('79eac9d0-baf9-11ce-8c82-00aa004ba90b').bytes_le
URL_GUID = UUID('79eac9e0-baf9-11ce-8c82-00aa004ba90b').bytes_le
FILE_GUID = UUID('00000303-0000-0000-c000-000000000046').bytes_le


def hyperlink(row, col, target, local=False):
    address = target.encode('utf-16le')
    if local:
        short = target.encode('cp1252', errors='replace') + b'\0'
        moniker = (FILE_GUID + pack('<HI', 0, len(short)) + short + pack('<HH', 0xFFFF, 0xDEAD)
                   + bytes(20) + pack('<IIH', len(address) + 6, len(address), 3) + address)
    else:
        address += b'\0\0'
        moniker = URL_GUID + pack('<I', len(address)) + address
    data = pack('<4H', row, row, col, col) + HLINK_GUID + pack('<II', 2, 1 if local else 3) + moniker
    return pack('<HH', 0x01B8, len(data)) + data


def workbook(project, selected):
    book = xlwt.Workbook()
    sheet = book.add_sheet('QR-коды')
    header = xlwt.easyxf('font: bold on, colour white; pattern: pattern solid, fore_colour dark_blue; align: vert centre;')
    link = xlwt.easyxf('font: colour blue, underline single; align: vert centre;')
    names = {f['key']: f['label'] for f in project['fields']}
    for code in selected:
        for key, name in code['field_labels'].items():
            names.setdefault(key, name)
    # A BIFF8 sheet holds 256 columns. A new sheet handles projects whose fields
    # have changed often enough to exceed the limit of one wide register.
    fields = list(names)
    groups = [fields[i:i + 120] for i in range(0, len(fields), 120)] or [[]]
    for index, keys in enumerate(groups):
        if index:
            sheet = book.add_sheet(f'QR-коды {index + 1}')
        headers = [('Название QR', 34), ('Файл SVG', 40), ('Постоянный адрес QR', 64), ('Итоговая ссылка', 80)]
        for key in keys:
            headers.extend([(names[key], 24), (key, 26)])
        for col, (title, width) in enumerate(headers):
            sheet.write(0, col, title, header)
            sheet.col(col).width = width * 256
        sheet.panes_frozen = True
        sheet.horz_split_pos = 1
        records = []
        for row, code in enumerate(selected, 1):
            sheet.write(row, 0, code['name'])
            for col, (label, target, local) in enumerate([
                (code['filename'], 'QR SVG\\' + code['filename'], True),
                (code['qr_url'], code['qr_url'], False), (code['target_url'], code['target_url'], False)
            ], 1):
                sheet.write(row, col, label, link)
                records.append(hyperlink(row, col, target, local))
            for offset, key in enumerate(keys):
                tag = code['tags'].get(key)
                if tag:
                    sheet.write(row, 4 + 2 * offset, tag['label'])
                    sheet.write(row, 5 + 2 * offset, tag['value'])
        # xlwt has no HLink API. Insert the records before this sheet's EOF;
        # the workbook writer calculates the full sheet offsets afterwards.
        original = sheet.get_biff_data
        def with_links(original=original, links=b''.join(records)):
            data = original()
            return data[:-4] + links + data[-4:]
        sheet.get_biff_data = with_links
    output = BytesIO()
    book.save(output)
    return output.getvalue()


def archive(project, selected):
    output = BytesIO()
    with ZipFile(output, 'w', compression=ZIP_DEFLATED) as result:
        result.writestr('QR-коды.xls', workbook(project, selected))
        for code in selected:
            result.writestr('QR SVG/' + code['filename'], svg(code['qr_url']))
            result.writestr('QR PNG/' + code['filename'][:-4] + '.png', png(code['qr_url']))
    return output.getvalue()
