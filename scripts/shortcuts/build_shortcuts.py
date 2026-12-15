#!/usr/bin/env python3
"""
Build the two ONI iPhone Shortcut templates (docs/IPHONE-SHORTCUT-TEMPLATE.md) from code and sign them.

    python3 scripts/shortcuts/build_shortcuts.py            # writes apps/web/public/shortcuts/*.shortcut
    python3 scripts/shortcuts/build_shortcuts.py --unsigned # plist only (no macOS / iCloud needed)

Signing uses macOS `shortcuts sign --mode anyone` (needs a Mac signed in to iCloud). iOS only imports signed files.
The templates hold no secret: the device key is created when the owner scans the one-time pairing QR and is kept in
a file on the iPhone (Shortcuts/ONI/device.txt).
"""
import argparse
import os
import plistlib
import subprocess
import sys
import tempfile
import uuid

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_DIR = os.path.join(ROOT, 'apps', 'web', 'public', 'shortcuts')
# iOS saves text as .txt whatever the path says (device.json became device.txt), so name it that way
DEVICE_FILE = 'ONI/device.txt'
OBJ = '￼'  # placeholder a variable occupies inside a text field


# ── plist building blocks ────────────────────────────────────────────────────

def new_id():
    return str(uuid.uuid4()).upper()


def output_ref(action_uuid, name):
    return {'OutputUUID': action_uuid, 'Type': 'ActionOutput', 'OutputName': name}


SHORTCUT_INPUT = {'Type': 'ExtensionInput'}
# The notification that fired the attached automation (as in a Shortcut shared from iOS 26 with its trigger)
TRIGGER_OUTPUT = {'Type': 'TriggerOutput', 'TriggerIdentifier': 'WFNotificationTrigger'}


def notification_trigger():
    """'When I receive a notification from …' with no app chosen: the owner picks their bank app after import.
    The automation arrives turned off; the owner turns it on."""
    return {
        'WFTriggerIdentifier': 'WFNotificationTrigger',
        'WFTriggerUUID': new_id(),
        'WFTriggerSerializedParameters': {
            'Conditions': {
                'Value': {'WFActionParameterFilterPrefix': 1, 'WFActionParameterFilterTemplates': [],
                          'WFContentPredicateBoundedDate': False},
                'WFSerializationType': 'WFContentPredicateTableTemplate',
            },
        },
    }


def attachment(ref):
    """A whole parameter that is one variable."""
    return {'Value': ref, 'WFSerializationType': 'WFTextTokenAttachment'}


def text(*parts):
    """A text field mixing literal strings and variables (refs are dicts)."""
    s, ranges = '', {}
    for p in parts:
        if isinstance(p, dict):
            ranges['{%d, 1}' % len(s)] = p
            s += OBJ
        else:
            s += p
    if not ranges:
        return s
    return {'Value': {'string': s, 'attachmentsByRange': ranges}, 'WFSerializationType': 'WFTextTokenString'}


def plain(s):
    return {'Value': {'string': s}, 'WFSerializationType': 'WFTextTokenString'}


def dictionary(items):
    """Key/value fields (JSON body, headers): items = [(key, text-or-ref), …]"""
    return {
        'Value': {
            'WFDictionaryFieldValueItems': [
                {'WFItemType': 0, 'WFKey': plain(k), 'WFValue': text(v) if isinstance(v, dict) else plain(v)}
                for k, v in items
            ]
        },
        'WFSerializationType': 'WFDictionaryFieldValue',
    }


def action(identifier, **params):
    return {'WFWorkflowActionIdentifier': f'is.workflow.actions.{identifier}', 'WFWorkflowActionParameters': params}


def workflow(actions, *, glyph, color, accepts_input, triggers=None):
    w = {
        'WFWorkflowClientVersion': '5114.0.8.3',
        'WFWorkflowMinimumClientVersion': 900,
        'WFWorkflowMinimumClientVersionString': '900',
        'WFWorkflowIcon': {'WFWorkflowIconStartColor': color, 'WFWorkflowIconGlyphNumber': glyph},
        'WFWorkflowImportQuestions': [],
        'WFWorkflowTypes': [],
        'WFQuickActionSurfaces': [],
        'WFWorkflowHasShortcutInputVariables': accepts_input,
        'WFWorkflowInputContentItemClasses': (
            ['WFStringContentItem', 'WFRichTextContentItem', 'WFGenericFileContentItem'] if accepts_input else []
        ),
        'WFWorkflowOutputContentItemClasses': [],
        'WFWorkflowActions': actions,
    }
    if triggers:
        w['WFWorkflowTriggers'] = triggers
    return w


def if_no_value(ref, body):
    """If <ref> does not have any value: body. End If."""
    group = new_id()
    return [
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=0, WFCondition=101,
               WFInput={'Type': 'Variable', 'Variable': attachment(ref)}),
        *body,
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=2),
    ]


# ── 1. ONI – Kết nối iPhone ──────────────────────────────────────────────────

def pair_shortcut():
    scan, fetch, key, url, err, shop, tail, js = (new_id() for _ in range(8))
    scan_out = output_ref(scan, 'QR/Barcode')
    fetch_out = output_ref(fetch, 'Contents of URL')
    key_out = output_ref(key, 'Dictionary Value')
    url_out = output_ref(url, 'Dictionary Value')
    err_out = output_ref(err, 'Dictionary Value')

    def value_of(uid, k):
        return action('getvalueforkey', UUID=uid, WFGetDictionaryValueType='Value', WFDictionaryKey=k,
                      WFInput=attachment(fetch_out))

    actions = [
        action('comment', WFCommentActionText=(
            'ONI – Kết nối iPhone. Quét mã QR "Kết nối iPhone" trong ONI (Cài đặt › Đối soát tự động). '
            'Mã dùng một lần, hết hạn sau 10 phút. Không quét mã bằng Camera.')),
        action('scanbarcode', UUID=scan),
        # The QR holds the one-time pairing link of this ONI server; POST it once
        action('downloadurl', UUID=fetch, WFURL=text(scan_out), WFHTTPMethod='POST', WFHTTPBodyType='JSON',
               WFJSONValues=dictionary([])),
        value_of(key, 'device_key'),
        value_of(err, 'error'),
        *if_no_value(key_out, [
            action('alert', WFAlertActionTitle='Không kết nối được',
                   WFAlertActionMessage=text(err_out), WFAlertActionCancelButtonShown=False),
            action('exit'),
        ]),
        value_of(url, 'ingest_url'),
        value_of(shop, 'shop_name'),
        value_of(tail, 'account_tail'),
        action('gettext', UUID=js, WFTextActionText=text('{"key":"', key_out, '","url":"', url_out, '"}')),
        action('documentpicker.save', WFInput=attachment(output_ref(js, 'Text')), WFAskWhereToSave=False,
               WFFileDestinationPath=DEVICE_FILE, WFSaveFileOverwrite=True),
        action('alert', WFAlertActionTitle='Đã kết nối ONI',
               WFAlertActionMessage=text('iPhone này đã kết nối với ', output_ref(shop, 'Dictionary Value'),
                                         ', tài khoản …', output_ref(tail, 'Dictionary Value'),
                                         '. Bước tiếp theo: mở phím tắt "ONI – Gửi thông báo chuyển khoản", '
                                         'chọn app ngân hàng và bật tự động hoá.'),
               WFAlertActionCancelButtonShown=False),
    ]
    return workflow(actions, glyph=59511, color=4282601983, accepts_input=False)


# ── 2. ONI – Gửi thông báo chuyển khoản ──────────────────────────────────────

# Keep in sync with CONNECTION_TEST_MESSAGE in apps/web/lib/server/bankNotify/service.ts
TEST_MESSAGE = 'ONI-KIEM-TRA-KET-NOI'


def connection_test(url_ref, key_ref):
    send, ok, err = (new_id() for _ in range(3))
    send_out = output_ref(send, 'Contents of URL')
    ok_out = output_ref(ok, 'Dictionary Value')
    return [
        action('downloadurl', UUID=send, WFURL=text(url_ref), WFHTTPMethod='POST', WFHTTPBodyType='JSON',
               WFHTTPHeaders=dictionary([('X-Oni-Device-Key', key_ref)]),
               WFJSONValues=dictionary([('event_id', 'oni-test-connection'), ('message', TEST_MESSAGE)])),
        action('getvalueforkey', UUID=ok, WFGetDictionaryValueType='Value', WFDictionaryKey='message',
               WFInput=attachment(send_out)),
        action('getvalueforkey', UUID=err, WFGetDictionaryValueType='Value', WFDictionaryKey='error',
               WFInput=attachment(send_out)),
        *if_no_value(ok_out, [
            action('alert', WFAlertActionTitle='Chưa kết nối được ONI',
                   WFAlertActionMessage=text(output_ref(err, 'Dictionary Value')), WFAlertActionCancelButtonShown=False),
            action('exit'),
        ]),
        action('alert', WFAlertActionTitle='Kết nối thành công', WFAlertActionMessage=text(ok_out),
               WFAlertActionCancelButtonShown=False),
        action('exit'),
    ]


def notify_shortcut():
    file_, conf, key, url, msg, digest, send = (new_id() for _ in range(7))
    conf_out = output_ref(conf, 'Dictionary')
    msg_out = output_ref(msg, 'Text')

    actions = [
        action('comment', WFCommentActionText=(
            'ONI – Gửi thông báo chuyển khoản. Ở dòng "Khi tôi nhận được thông báo từ", chạm để chọn app ngân hàng, '
            'rồi bật tự động hoá. Chạy "ONI – Kết nối iPhone" trước. Bấm ▶ (không có thông báo) để gửi tin thử. '
            'Không chỉnh khoá trong tệp ONI/device.txt.')),
        action('documentpicker.open', UUID=file_, WFGetFilePath=DEVICE_FILE, WFShowFilePicker=False,
               WFFileErrorIfNotFound=False),
        *if_no_value(output_ref(file_, 'File'), [
            action('notification', WFNotificationActionTitle='ONI chưa kết nối',
                   WFNotificationActionBody='Chạy phím tắt "ONI – Kết nối iPhone" và quét mã trong ONI trước.'),
            action('exit'),
        ]),
        action('detect.dictionary', UUID=conf, WFInput=attachment(output_ref(file_, 'File'))),
        action('getvalueforkey', UUID=key, WFGetDictionaryValueType='Value', WFDictionaryKey='key',
               WFInput=attachment(conf_out)),
        action('getvalueforkey', UUID=url, WFGetDictionaryValueType='Value', WFDictionaryKey='url',
               WFInput=attachment(conf_out)),
        # The notification (or text) passed in by the automation, as plain text
        # The bank notification: from the attached automation, or passed in by an automation that runs this Shortcut
        action('gettext', UUID=msg, WFTextActionText=text(TRIGGER_OUTPUT, SHORTCUT_INPUT)),
        # Run by hand (no notification): send ONI's fixed connection test and show the answer
        *if_no_value(msg_out, connection_test(output_ref(url, 'Dictionary Value'), output_ref(key, 'Dictionary Value'))),
        # Same notice delivered twice → same event_id → ONI records it once
        action('hash', UUID=digest, WFHashType='SHA256', WFInput=attachment(msg_out)),
        action('downloadurl', UUID=send, WFURL=text(output_ref(url, 'Dictionary Value')), WFHTTPMethod='POST',
               WFHTTPBodyType='JSON',
               WFHTTPHeaders=dictionary([('X-Oni-Device-Key', output_ref(key, 'Dictionary Value'))]),
               WFJSONValues=dictionary([
                   ('event_id', output_ref(digest, 'Hash')),
                   ('message', msg_out),
               ])),
        # No alert on success: a notice per transfer would be noise
    ]
    return workflow(actions, glyph=59446, color=4251333119, accepts_input=True, triggers=[notification_trigger()])


SHORTCUTS = {
    'oni-ket-noi-iphone.shortcut': pair_shortcut,
    'oni-gui-thong-bao-chuyen-khoan.shortcut': notify_shortcut,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--unsigned', action='store_true', help='write plain plists (cannot be imported on iOS)')
    ap.add_argument('--out', default=OUT_DIR)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    for name, build in SHORTCUTS.items():
        target = os.path.join(args.out, name)
        if args.unsigned:
            with open(target, 'wb') as f:
                plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)
            print('unsigned', target)
            continue
        with tempfile.TemporaryDirectory() as tmp:
            raw = os.path.join(tmp, name)
            with open(raw, 'wb') as f:
                plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)
            # `shortcuts sign` now and then fails with "The file doesn't exist"; a retry succeeds
            for attempt in range(3):
                if os.path.exists(target):
                    os.remove(target)
                res = subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', raw, '--output', target],
                                     capture_output=True, text=True)
                if res.returncode == 0 and os.path.exists(target):
                    break
            else:
                sys.exit(f'signing {name} failed: {res.stderr.strip() or res.stdout.strip()}')
        os.chmod(target, 0o644)
        print('signed', target)


if __name__ == '__main__':
    main()
