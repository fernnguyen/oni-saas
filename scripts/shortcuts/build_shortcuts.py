#!/usr/bin/env python3
"""
Build the ONI iPhone Shortcut template (docs/IPHONE-SHORTCUT-TEMPLATE.md) from code and sign them.

    python3 scripts/shortcuts/build_shortcuts.py            # writes apps/web/public/shortcuts/*.shortcut
    python3 scripts/shortcuts/build_shortcuts.py --unsigned # plist only (no macOS / iCloud needed)

To share by AirDrop or chat, send scripts/shortcuts/share/<Vietnamese name>.shortcut: iOS names the Shortcut after the file.

Signing uses macOS `shortcuts sign --mode anyone` (needs a Mac signed in to iCloud). iOS only imports signed files.
The template holds no secret: the device key is created on the first run, from the one-time pairing link (copied in ONI
or scanned from its QR), and is kept in a file on the iPhone (Shortcuts/ONI/device.txt).
"""
import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import uuid

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_DIR = os.path.join(ROOT, 'apps', 'web', 'public', 'shortcuts')
# iOS names an imported Shortcut after the file. The web download gets the Vietnamese name from next.config.mjs;
# AirDrop / Zalo send the file as it is, so a copy named for people is written here (not committed).
SHARE_DIR = os.path.join(ROOT, 'scripts', 'shortcuts', 'share')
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


def if_has_value(ref, body):
    """If <ref> has any value: body. End If."""
    group = new_id()
    return [
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=0, WFCondition=100,
               WFInput={'Type': 'Variable', 'Variable': attachment(ref)}),
        *body,
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=2),
    ]


# ── ONI – Gửi thông báo chuyển khoản (the only template) ─────────────────────
# One Shortcut does everything, so an owner downloads one file:
#   • run by hand, not connected yet → connect (pairing link copied in ONI, or scan its QR), then send the test
#   • run by hand, connected          → send ONI's connection test and show the answer
#   • fired by the attached automation (a bank notification) → forward it to ONI, silently
PAIR_PATH_MARK = 'bank-notify/pair'


def pair_flow():
    """Connect this iPhone: POST the one-time pairing link and keep {key,url} in ONI/device.txt."""
    clip, clip_text, scan, pick, fetch, key, err, url, js = (new_id() for _ in range(9))
    group = new_id()
    fetch_out = output_ref(fetch, 'Contents of URL')
    key_out = output_ref(key, 'Dictionary Value')

    def value_of(uid, k):
        return action('getvalueforkey', UUID=uid, WFGetDictionaryValueType='Value', WFDictionaryKey=k,
                      WFInput=attachment(fetch_out))

    return [
        # Owner on the iPhone itself tapped "Sao chép link kết nối" in ONI; otherwise scan the QR on the computer
        action('getclipboard', UUID=clip),
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=0, WFCondition=99,
               WFConditionalActionString=PAIR_PATH_MARK,
               WFInput={'Type': 'Variable', 'Variable': attachment(output_ref(clip, 'Clipboard'))}),
        action('setclipboard', WFInput=''),  # the link is single-use: do not leave it behind
        action('gettext', UUID=clip_text, WFTextActionText=text(output_ref(clip, 'Clipboard'))),
        action('conditional', GroupingIdentifier=group, WFControlFlowMode=1),
        action('scanbarcode', UUID=scan),
        action('conditional', UUID=pick, GroupingIdentifier=group, WFControlFlowMode=2),
        action('downloadurl', UUID=fetch, WFURL=text(output_ref(pick, 'If Result')), WFHTTPMethod='POST',
               WFHTTPBodyType='JSON', WFJSONValues=dictionary([])),
        value_of(key, 'device_key'),
        value_of(err, 'error'),
        *if_no_value(key_out, [
            action('alert', WFAlertActionTitle='Không kết nối được',
                   WFAlertActionMessage=text(output_ref(err, 'Dictionary Value'),
                                             '\n\nTrong ONI, bấm "Kết nối iPhone" để lấy mã mới rồi bấm ▶ lại.'),
                   WFAlertActionCancelButtonShown=False),
            action('exit'),
        ]),
        value_of(url, 'ingest_url'),
        action('gettext', UUID=js, WFTextActionText=text('{"key":"', key_out, '","url":"', output_ref(url, 'Dictionary Value'), '"}')),
        action('documentpicker.save', WFInput=attachment(output_ref(js, 'Text')), WFAskWhereToSave=False,
               WFFileDestinationPath=DEVICE_FILE, WFSaveFileOverwrite=True),
    ]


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
            # Revoked / suspended / another branch mode: say why, and offer to connect again (Cancel stops here)
            action('alert', WFAlertActionTitle='Chưa kết nối được ONI',
                   WFAlertActionMessage=text(output_ref(err, 'Dictionary Value'),
                                             '\n\nBấm OK để kết nối lại (cần mã "Kết nối iPhone" mới trong ONI).'),
                   WFAlertActionCancelButtonShown=True),
            *pair_flow(),
            action('alert', WFAlertActionTitle='Đã kết nối lại',
                   WFAlertActionMessage='Bấm ▶ thêm một lần để gửi thử.', WFAlertActionCancelButtonShown=False),
            action('exit'),
        ]),
        action('alert', WFAlertActionTitle='Kết nối thành công',
               WFAlertActionMessage=text(ok_out, '\n\nBước cuối: chạm nút › cạnh tên app ngân hàng ở đầu phím tắt này, bật "Tự động hóa" và tắt "Thông báo".'),
               WFAlertActionCancelButtonShown=False),
        action('exit'),
    ]


def notify_shortcut():
    msg, file1, file2, conf, key, url, digest, send = (new_id() for _ in range(8))
    msg_out = output_ref(msg, 'Text')
    conf_out = output_ref(conf, 'Dictionary')
    key_ref = output_ref(key, 'Dictionary Value')
    url_ref = output_ref(url, 'Dictionary Value')

    def open_key_file(uid):
        return action('documentpicker.open', UUID=uid, WFGetFilePath=DEVICE_FILE, WFShowFilePicker=False,
                      WFFileErrorIfNotFound=False)

    actions = [
        action('comment', WFCommentActionText=(
            'ONI – Gửi thông báo chuyển khoản. 1) Ở dòng "Khi tôi nhận được thông báo từ", chọn app ngân hàng. '
            '2) Bấm ▶: lần đầu phím tắt kết nối với ONI (dùng link đã sao chép hoặc quét mã "Kết nối iPhone" trong ONI) '
            'rồi gửi thử. 3) Chạm nút › cạnh tên app ngân hàng: bật "Tự động hóa", tắt "Thông báo". '
            'Không chỉnh tệp ONI/device.txt.')),
        # The bank notification: from the attached automation, or passed in by an automation that runs this Shortcut
        action('gettext', UUID=msg, WFTextActionText=text(TRIGGER_OUTPUT, SHORTCUT_INPUT)),
        open_key_file(file1),
        *if_no_value(output_ref(file1, 'File'), [
            # Fired by a notification before the iPhone was connected: nothing to do, and no camera in the background
            *if_has_value(msg_out, [
                action('notification', WFNotificationActionTitle='ONI chưa kết nối',
                       WFNotificationActionBody='Mở phím tắt "ONI – Gửi thông báo chuyển khoản" và bấm ▶ để kết nối.'),
                action('exit'),
            ]),
            *pair_flow(),
        ]),
        open_key_file(file2),
        action('detect.dictionary', UUID=conf, WFInput=attachment(output_ref(file2, 'File'))),
        action('getvalueforkey', UUID=key, WFGetDictionaryValueType='Value', WFDictionaryKey='key',
               WFInput=attachment(conf_out)),
        action('getvalueforkey', UUID=url, WFGetDictionaryValueType='Value', WFDictionaryKey='url',
               WFInput=attachment(conf_out)),
        # Run by hand (no notification): ONI's fixed connection test, with its answer on screen
        *if_no_value(msg_out, connection_test(url_ref, key_ref)),
        # Same notice delivered twice → same event_id → ONI records it once
        action('hash', UUID=digest, WFHashType='SHA256', WFInput=attachment(msg_out)),
        action('downloadurl', UUID=send, WFURL=text(url_ref), WFHTTPMethod='POST', WFHTTPBodyType='JSON',
               WFHTTPHeaders=dictionary([('X-Oni-Device-Key', key_ref)]),
               WFJSONValues=dictionary([('event_id', output_ref(digest, 'Hash')), ('message', msg_out)])),
        # No alert on success: a notice per transfer would be noise
    ]
    return workflow(actions, glyph=59446, color=4251333119, accepts_input=True, triggers=[notification_trigger()])


SHORTCUTS = {
    'oni-gui-thong-bao-chuyen-khoan.shortcut': notify_shortcut,
}
DISPLAY_NAMES = {
    'oni-gui-thong-bao-chuyen-khoan.shortcut': 'ONI – Gửi thông báo chuyển khoản.shortcut',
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
        if args.out == OUT_DIR and name in DISPLAY_NAMES:
            os.makedirs(SHARE_DIR, exist_ok=True)
            share = os.path.join(SHARE_DIR, DISPLAY_NAMES[name])
            shutil.copyfile(target, share)
            print('for AirDrop', share)


if __name__ == '__main__':
    main()
