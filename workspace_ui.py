"""Adapt the pinned, offline diagrams.net browser distribution for WebOS."""
import hashlib


def workspace_editor(data):
    # Upstream publishes app.min.js as the runtime in this Git revision.
    if hashlib.sha256(data).hexdigest() != 'f8a3fcdcf4fcc49bdcb78ce06c20ad17006a72a4f8f0c1514a834e7f70bdf03c':
        raise ValueError('Review the diagrams.net browser distribution')
    source = data.decode('utf-8')

    def remove_control(text, begin, end):
        if text.count(begin) != 1:
            raise ValueError('Review the diagrams.net control starting with ' + begin)
        start = text.index(begin)
        stop = text.index(end, start) + len(end)
        return text[:start] + text[stop:]

    # Remove the project badge as it is created, including its hover handlers.
    source = remove_control(source, 'var F=document.createElement("a");F.href="https://github.com/jgraph/drawio";',
                            'this.tabContainer.appendChild(F);')
    # PlantUML text and preview remain usable without the issue-tracker link.
    source = remove_control(source, '"plantUml"==e&&(r=document.createElement("div"),r.style.display="inline-block",',
                            'd.appendChild(r));')
    # Display the bundled keyboard reference in an editor dialog. This is also
    # how the upstream desktop editor presents the same shortcut sheet offline.
    action = 'b.actions.addAction("keyboardShortcuts...",function(){'
    branch = 'if(EditorUi.isElectronApp){'
    fallback = '}else mxClient.IS_CHROMEAPP||navigator.standalone?b.openLink("https://app.diagrams.net/shortcuts.svg"):b.openLink("shortcuts.svg")'
    if source.count(action + branch) != 1 or source.count(fallback) != 1:
        raise ValueError('Review the diagrams.net keyboard shortcut action')
    source = source.replace(action + branch, action).replace(fallback, '')
    return source.encode('utf-8')
