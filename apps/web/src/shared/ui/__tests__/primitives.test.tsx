import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  LoadingState,
  Modal,
  Select,
  Switch,
  Tag,
  Textarea,
} from "../index";

describe("shared UI primitives", () => {
  it("Button renders variants, blocks clicks while loading and exposes aria-busy", () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button variant="primary" onClick={onClick}>保存</Button>);
    const button = screen.getByRole("button", { name: "保存" });
    expect(button.className).toContain("ob-btn--primary");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<Button variant="primary" loading onClick={onClick}>保存</Button>);
    expect(screen.getByRole("button")).toBeDisabled();
    expect(screen.getByRole("button")).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("IconButton always renders an accessible name", () => {
    render(<IconButton label="关闭对话框" icon={<span aria-hidden>×</span>} />);
    expect(screen.getByRole("button", { name: "关闭对话框" })).toHaveAttribute("title", "关闭对话框");
  });

  it("Field primitives associate labels with controls", () => {
    render(
      <Field label="名称" htmlFor="name" hint="用于显示">
        <Input id="name" defaultValue="周报" />
      </Field>,
    );
    expect(screen.getByLabelText("名称")).toHaveValue("周报");
    expect(screen.getByText("用于显示")).toBeInTheDocument();
  });

  it("Select and Textarea render native controls", () => {
    render(
      <>
        <Select aria-label="风格" defaultValue="a"><option value="a">A</option></Select>
        <Textarea aria-label="备注" defaultValue="hi" />
      </>,
    );
    expect(screen.getByRole("combobox", { name: "风格" })).toHaveValue("a");
    expect(screen.getByRole("textbox", { name: "备注" })).toHaveValue("hi");
  });

  it("Switch exposes role=switch and reports changes", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="启用记忆" />);
    const control = screen.getByRole("switch", { name: "启用记忆" });
    fireEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("Modal is labelled, closes on Escape and restores body scroll", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} title="确认删除" description="此操作不可撤销">
        <p>内容</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("dialog")).toHaveAccessibleName("确认删除");
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();

    rerender(<Modal open={false} onClose={onClose} title="确认删除" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("State views and badges render their text", () => {
    render(
      <>
        <EmptyState title="还没有技能" description="从文件夹导入或浏览市场" />
        <ErrorState message="网络不可用" onRetry={() => {}} />
        <LoadingState label="加载中" />
        <Tag tone="success">已启用</Tag>
        <Alert tone="warning" title="注意">即将删除</Alert>
      </>,
    );
    expect(screen.getByText("还没有技能")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("网络不可用");
    expect(screen.getAllByRole("status").some((node) => node.textContent?.includes("加载中"))).toBe(true);
    expect(screen.getByText("已启用")).toBeInTheDocument();
    expect(screen.getAllByRole("status").some((node) => node.textContent?.includes("即将删除"))).toBe(true);
  });
});
