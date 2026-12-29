import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModelSelector } from './ModelSelector';

describe('ModelSelector', () => {
  it('should render select with current model selected', () => {
    render(
      <ModelSelector model="claude-sonnet-5-6" onModelChange={vi.fn()} />
    );

    const select = screen.getByRole('combobox');
    expect(select).toHaveValue('claude-sonnet-5-6');
  });

  it('should display all model options', () => {
    render(
      <ModelSelector model="claude-sonnet-5-6" onModelChange={vi.fn()} />
    );

    expect(screen.getByText('Claude Sonnet 5.6')).toBeInTheDocument();
    expect(screen.getByText('Claude Opus 5.6')).toBeInTheDocument();
    expect(screen.getByText('Claude Haiku 5.5')).toBeInTheDocument();
  });

  it('should call onModelChange when selection changes', () => {
    const onModelChange = vi.fn();
    render(
      <ModelSelector model="claude-sonnet-5-6" onModelChange={onModelChange} />
    );

    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'claude-haiku-5-5' } });

    expect(onModelChange).toHaveBeenCalledWith('claude-haiku-5-5');
  });
});
