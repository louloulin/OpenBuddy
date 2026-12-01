import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { permissionModeSet } from "@openbuddy/client/agent-client";
import { PermissionPicker } from "../PermissionPicker";
import { AppDialogHost } from "../../../shared/ui/AppDialog";

vi.mock("@openbuddy/client/ipc", () => ({ invoke: vi.fn(), save: vi.fn(), listen: vi.fn(async () => () => {}), hasPreloadBridge: () => true }));
vi.mock("@openbuddy/client/agent-client", async (orig) => ({
  ...(await orig<typeof import("@openbuddy/client/agent-client")>()),
  permissionModeGet: vi.fn(async () => "ask"),
  permissionModeSet: vi.fn(async () => {}),
}));
beforeEach(() => vi.clearAllMocks());

it("asks twice, with a ticked risk box, before 完全访问", async () => {
  render(<><PermissionPicker /><AppDialogHost /></>);
  fireEvent.click(await screen.findByRole("button", { name: /审批模式/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /完全访问/ }));
  const confirm = await screen.findByRole("button", { name: "切换到完全访问" });
  expect(confirm).toBeDisabled();
  expect(permissionModeSet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText(/我了解风险/));
  fireEvent.click(confirm);
  await waitFor(() => expect(permissionModeSet).toHaveBeenCalledWith("always-approve"));
  expect(await screen.findByRole("button", { name: /完全访问/ })).toHaveClass("permission-picker__trigger--full");
});

it("switching to a safer mode needs no confirmation", async () => {
  render(<><PermissionPicker /><AppDialogHost /></>);
  fireEvent.click(await screen.findByRole("button", { name: /审批模式/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /自动模式/ }));
  await waitFor(() => expect(permissionModeSet).toHaveBeenCalledWith("auto"));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("home trigger shows only the icon in the default mode and the mode name once relaxed (B0-1 / §8.1)", async () => {
  render(<><PermissionPicker compactWhenDefault /><AppDialogHost /></>);
  const trigger = await screen.findByRole("button", { name: /审批模式/ });
  expect(trigger).toHaveClass("permission-picker__trigger--compact");
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /自动模式/ }));
  await waitFor(() => expect(permissionModeSet).toHaveBeenCalledWith("auto"));
  const relaxed = await screen.findByRole("button", { name: /自动模式/ });
  expect(relaxed).not.toHaveClass("permission-picker__trigger--compact");
  expect(relaxed.textContent).toContain("自动模式");
});
