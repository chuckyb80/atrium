# SPDX-License-Identifier: MIT
"""Unreal runs this file when the project opens. It builds the house the first time,
and again whenever Atrium has exported a newer version."""
import unreal

import atrium_import

_handle = None


def _when_ready(_delta):
    global _handle
    # Wait until the editor has finished finding its files, or the import would miss some.
    if unreal.AssetRegistryHelpers.get_asset_registry().is_loading_assets():
        return
    unreal.unregister_slate_post_tick_callback(_handle)
    try:
        if not atrium_import.is_current():
            atrium_import.build()
    except Exception as e:  # noqa: BLE001 - show it to the person instead of failing quietly
        unreal.log_error("Atrium: %s" % e)
        unreal.EditorDialog.show_message("Atrium", "The house could not be built:\n\n%s" % e, unreal.AppMsgType.OK)


_handle = unreal.register_slate_post_tick_callback(_when_ready)
