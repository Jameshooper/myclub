"""Config flow: the maiklubi add-on submits url + webhook_id itself; a person can also fill it in."""
from __future__ import annotations

import voluptuous as vol

from homeassistant.components import webhook
from homeassistant.config_entries import ConfigEntry, ConfigFlow, OptionsFlow
from homeassistant.const import CONF_URL, CONF_WEBHOOK_ID
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN


def claude_link(hass: HomeAssistant, webhook_id: str) -> str:
    """The address to give Claude, on the Nabu Casa remote address when there is one."""
    base = "<your Nabu Casa remote URL>"
    try:
        from homeassistant.components import cloud

        base = cloud.async_remote_ui_url(hass)
    except Exception:  # noqa: BLE001 - cloud missing or not connected: show the path only
        pass
    return f"{base}/api/webhook/{webhook_id}"


class MaiklubiMcpFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return ShowLinkFlow()

    async def async_step_user(self, user_input=None):
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        if user_input is not None:
            return self.async_create_entry(
                title="maiklubi MCP",
                data={
                    CONF_URL: user_input[CONF_URL],
                    CONF_WEBHOOK_ID: user_input.get(CONF_WEBHOOK_ID) or webhook.async_generate_id(),
                },
            )
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {vol.Required(CONF_URL): str, vol.Optional(CONF_WEBHOOK_ID): str}
            ),
        )


class ShowLinkFlow(OptionsFlow):
    """Configure only shows the private link for Claude. Home Assistant lets only admins open it."""

    async def async_step_init(self, user_input=None):
        if user_input is not None:
            return self.async_create_entry(data=dict(self.config_entry.options))
        return self.async_show_form(
            step_id="init",
            data_schema=vol.Schema({}),
            description_placeholders={"link": claude_link(self.hass, self.config_entry.data[CONF_WEBHOOK_ID])},
        )
