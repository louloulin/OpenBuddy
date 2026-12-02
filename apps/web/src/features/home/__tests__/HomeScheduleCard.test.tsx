import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Automation } from "@openbuddy/protocol/dto";

const automationsSnapshot = vi.fn();
const automationsSetStatus = vi.fn();
vi.mock("@openbuddy/client/api/automations", () => ({
  automationsSnapshot: (...args: unknown[]) => automationsSnapshot(...args),
  automationsSetStatus: (...args: unknown[]) => automationsSetStatus(...args),
}));

import { HomeScheduleCard } from "../HomeScheduleCard";

const automation = (overrides: Partial<Automation>): Automation => ({
  id: "a1",
  name: "早报",
  prompt: "",
  cwds: "",
  status: "ACTIVE",
  skills: [],
  connectorIds: [],
  permissionMode: "default",
  scheduleType: "recurring",
  schedule: { freq: "DAILY", interval: 1, byday: [], bymonthday: [], bymonth: [], byhour: 9, byminute: 0, intervalHours: 1 },
  pushToWeChat: false,
  createdAt: new Date().toISOString(),
  ...overrides,
});

describe("HomeScheduleCard", () => {
  beforeEach(() => {
    automationsSnapshot.mockReset();
    automationsSetStatus.mockReset();
    automationsSetStatus.mockResolvedValue(undefined);
  });
  afterEach(() => cleanup());

  it("shows active and paused tasks, pauses an active task and refreshes", async () => {
    automationsSnapshot.mockResolvedValue({
      automations: [
        automation({ id: "a1", name: "早报", nextRunAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
        automation({ id: "a2", name: "周报", status: "PAUSED" }),
      ],
      records: [],
    });
    render(<HomeScheduleCard />);
    expect(await screen.findByText("早报")).toBeInTheDocument();
    expect(screen.getByText("周报")).toBeInTheDocument();
    expect(screen.getByText("进行中")).toBeInTheDocument();
    expect(screen.getAllByText("已暂停").length).toBeGreaterThan(0);
    expect(screen.getByText(/分钟后/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    await waitFor(() => expect(automationsSetStatus).toHaveBeenCalledWith("a1", "PAUSED"));
    await waitFor(() => expect(automationsSnapshot).toHaveBeenCalledTimes(2));
  });

  it("hides the whole card when there are no tasks", async () => {
    automationsSnapshot.mockResolvedValue({ automations: [], records: [] });
    const { container } = render(<HomeScheduleCard />);
    await waitFor(() => expect(automationsSnapshot).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the automation page from 查看全部", async () => {
    automationsSnapshot.mockResolvedValue({ automations: [automation({})], records: [] });
    const onOpenAutomation = vi.fn();
    render(<HomeScheduleCard onOpenAutomation={onOpenAutomation} />);
    fireEvent.click(await screen.findByRole("button", { name: "查看全部" }));
    expect(onOpenAutomation).toHaveBeenCalledTimes(1);
  });
});
