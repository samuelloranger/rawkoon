import { fireEvent, render, screen } from "@testing-library/react";
import { type ComponentProps, createRef, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Crop, PixelCrop } from "react-image-crop";
import { AvatarCropDialog } from "./AvatarCropDialog";

vi.mock("@/components/dialog", () => ({
  Dialog: ({
    isOpen,
    title,
    children,
  }: {
    isOpen: boolean;
    title: string;
    children: ReactNode;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));

function renderDialog(
  overrides: Partial<ComponentProps<typeof AvatarCropDialog>> = {},
) {
  const props: ComponentProps<typeof AvatarCropDialog> = {
    selectedImageUrl: "blob:avatar",
    crop: undefined,
    completedCrop: undefined,
    imageRef: createRef<HTMLImageElement>(),
    isUploading: false,
    onCropChange: vi.fn(),
    onCropComplete: vi.fn(),
    onCancel: vi.fn(),
    onApply: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<AvatarCropDialog {...props} />) };
}

describe("AvatarCropDialog", () => {
  it("renders the crop image and centers a square crop on load", () => {
    const { props } = renderDialog();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const img = screen.getByAltText("settings.profile.profilePictureAlt");
    Object.defineProperty(img, "width", { value: 400 });
    Object.defineProperty(img, "height", { value: 200 });
    fireEvent.load(img);

    const crop = (props.onCropChange as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as Crop;
    expect(crop.unit).toBe("%");
    expect(crop.x + crop.width / 2).toBeCloseTo(50);
    expect(crop.y + crop.height / 2).toBeCloseTo(50);
  });

  it("disables apply until a completed crop exists and calls apply when clicked", () => {
    const apply = vi.fn();
    const { rerender, props } = renderDialog({ onApply: apply });
    const applyButton = screen.getByRole("button", {
      name: "settings.profile.applyCrop",
    });
    expect(applyButton).toBeDisabled();

    const completedCrop: PixelCrop = {
      unit: "px",
      x: 10,
      y: 10,
      width: 100,
      height: 100,
    };
    rerender(<AvatarCropDialog {...props} completedCrop={completedCrop} />);
    const enabledButton = screen.getByRole("button", {
      name: "settings.profile.applyCrop",
    });
    expect(enabledButton).toBeEnabled();
    fireEvent.click(enabledButton);
    expect(apply).toHaveBeenCalledOnce();
  });
});
