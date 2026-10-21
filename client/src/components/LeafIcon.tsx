type LeafIconProps = {
  className?: string;
  size?: number;
};

export default function LeafIcon({
  className = 'rounded-md object-cover',
  size = 20,
}: LeafIconProps) {
  return (
    <img
      src="/assets/leaf-chat-logo.jpg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className={className}
    />
  );
}
