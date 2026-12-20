// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveButton } from "../components/ui/confirm";
import { useViewMode } from "../components/ui/view-toggle";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("SaveButton", () => {
  it("asks first and saves only after Yes, save", async () => {
    const onSave = vi.fn();
    render(<SaveButton confirmDescription="The template will be saved." onSave={onSave}>Save template</SaveButton>);

    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("Are you sure?")).toBeTruthy();
    expect(screen.getByText("The template will be saved.")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Yes, save" }));
    await act(async () => {});
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("shows problems before asking when validate fails", async () => {
    const onSave = vi.fn();
    let valid = false;
    render(<SaveButton onSave={onSave} validate={() => valid}>Change password</SaveButton>);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    valid = true;
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does nothing when the question is cancelled", async () => {
    const onSave = vi.fn();
    render(<SaveButton onSave={onSave}>Save</SaveButton>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("submits its form after confirmation when it has no onSave", async () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <input defaultValue="x" name="title" />
        <SaveButton>Save changes</SaveButton>
      </form>,
    );
    // jsdom has no requestSubmit on older versions; the button falls back to it when present.
    const form = document.querySelector("form") as HTMLFormElement;
    form.requestSubmit = () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Yes, save" }));
    await act(async () => {});
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("useViewMode", () => {
  function Probe({ storageKey }: { storageKey: string }) {
    const [mode, setMode] = useViewMode(storageKey);
    return (
      <button onClick={() => setMode(mode === "list" ? "grid" : "list")} type="button">
        {mode}
      </button>
    );
  }

  it("starts as a list and remembers the choice for the next visit", async () => {
    const first = render(<Probe storageKey="papers" />);
    expect(screen.getByRole("button").textContent).toBe("list");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("button").textContent).toBe("grid");
    expect(window.localStorage.getItem("cbm:view:papers")).toBe("grid");
    first.unmount();

    render(<Probe storageKey="papers" />);
    await act(async () => {});
    expect(screen.getByRole("button").textContent).toBe("grid");
  });
});
