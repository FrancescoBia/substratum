import type { Meta, StoryObj } from "@storybook/react-vite";

import { Kbd, KbdGroup } from "@repo/ui/components/kbd";

const meta = {
  title: "Components/Kbd",
  component: Kbd,
  args: { children: "K" },
} satisfies Meta<typeof Kbd>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Group: Story = {
  render: (args) => (
    <KbdGroup>
      <Kbd {...args}>⌥</Kbd>
      <Kbd {...args}>1</Kbd>
    </KbdGroup>
  ),
};

export const InText: Story = {
  render: () => (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
      <Kbd>↵</Kbd> save & next · <Kbd>S</Kbd> skip
    </p>
  ),
};
