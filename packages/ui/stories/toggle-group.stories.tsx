import type { Meta, StoryObj } from "@storybook/react-vite";

import { ToggleGroup, ToggleGroupItem } from "@repo/ui/components/toggle-group";

const meta = {
  title: "Components/ToggleGroup",
  component: ToggleGroup,
  args: { "aria-label": "Theme", defaultValue: ["light"] },
  argTypes: {
    variant: { control: "inline-radio", options: ["default", "outline"] },
    size: { control: "inline-radio", options: ["default", "sm", "lg"] },
    orientation: { control: "inline-radio", options: ["horizontal", "vertical"] },
    spacing: { control: "number" },
    multiple: { control: "boolean" },
    disabled: { control: "boolean" },
  },
  render: (args) => (
    <ToggleGroup {...args}>
      <ToggleGroupItem value="light">Light</ToggleGroupItem>
      <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
      <ToggleGroupItem value="system">System</ToggleGroupItem>
    </ToggleGroup>
  ),
} satisfies Meta<typeof ToggleGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Outline: Story = {
  args: { variant: "outline", spacing: 0 },
};

export const Vertical: Story = {
  args: { orientation: "vertical" },
};
