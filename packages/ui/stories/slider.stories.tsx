import type { Meta, StoryObj } from "@storybook/react-vite";

import { Slider } from "@repo/ui/components/slider";

const meta = {
  title: "Components/Slider",
  component: Slider,
  args: { defaultValue: [40], thumbProps: { "aria-label": "Volume" } },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Slider>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Range: Story = { args: { defaultValue: [20, 70] } };

export const Disabled: Story = { args: { disabled: true } };
