// Bundled inside bindGroupView(host). Keep the same popover contract for tabs
// that were already open when the server switched group engines.
export const DropdownMenuTrigger = host.PopoverTrigger;
export const DropdownMenuLabel = 'div';
export const DropdownMenuSeparator = 'hr';
export const LoadingSpinner = () => <span className="spinner" aria-hidden="true" />;

export function DropdownMenu({ open, onOpenChange, children }) {
  const [trigger, menu] = children;
  return (
    <host.Popover open={open} onOpenChange={onOpenChange}>
      {trigger}
      <DropdownMenuContent {...menu.props} close={() => onOpenChange(false)} />
    </host.Popover>
  );
}

export function DropdownMenuContent({ children, close }) {
  const [label, options] = children;
  return (
    <host.PopoverContent>
      {label}
      <DropdownMenuRadioGroup {...options.props} close={close} />
    </host.PopoverContent>
  );
}

export function DropdownMenuRadioGroup({ children, value, close }) {
  return (
    <div className="popover-scroll-content" role="group">
      {children.flat().map(item => {
        if (item?.type !== DropdownMenuRadioItem) return item;
        return <DropdownMenuRadioItem key={item.props.value} {...item.props}
          checked={value === item.props.value} close={close} />;
      })}
    </div>
  );
}

export function DropdownMenuRadioItem({ children, checked, close, onSelect }) {
  function select() {
    close();
    onSelect();
  }
  return (
    <button type="button" aria-pressed={checked} onClick={select}>
      {children}
      {checked && <host.Check />}
    </button>
  );
}
