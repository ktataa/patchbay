# First the time of the reading in ms and a steady clock in ms (the time of day can be changed), then one line per process: pid, parent, start in ticks, CPU of its own, CPU of the
# children it outlived, memory in bytes, times each such child is counted, start as a date (UTC).
# Counted twice: the children of a process that ignores SIGCHLD (P_NOCLDWAIT in its flags).
# From the macOS kernel (proc_pid_rusage, version 4), which keeps what ps leaves out: the CPU of finished children, and
# the memory macOS compressed. CPU and start are in ticks (sysctl hw.tbfrequency). "-" when it is over, "x" when it is another user's.
use strict;
use Time::HiRes qw(time clock_gettime CLOCK_MONOTONIC);
my $out;
my $from = clock_gettime(CLOCK_MONOTONIC);
# A program that ends between the list and its reading takes its last CPU to its parent, maybe read already: list and
# read again, unless this Mac is slow just now. One that was over before the list (Z) stays that way until its parent collects it.
for my $try (1 .. 4) {
  my $missed = 0;
  my @ps = `/bin/ps -axo pid=,ppid=,flags=,stat=,lstart=`;
  $out = sprintf "at %d %d\n", time * 1000, clock_gettime(CLOCK_MONOTONIC) * 1000;
  for (@ps) {
    my ($pid, $ppid, $flags, $stat, $date) = /(\d+)\s+(\d+)\s+([0-9a-f]+)\s+(\S+)\s+(.*\S)/ or next;
    next if $ppid == $$; # ps itself
    $date =~ s/\s+/ /g;
    my $b = "\0" x 512;
    if (syscall(336, 9, $pid + 0, 4, 0, $b, 0) != 0) {
      my $other = $!{EPERM};
      $missed ||= !$other && $stat !~ /^Z/;
      $out .= "$pid $ppid " . ($other ? "x" : "-") . "\n";
      next;
    }
    my @q = unpack('x16 Q12', $b);
    $out .= join(' ', $pid, $ppid, $q[8], $q[0] + $q[1], $q[10] + $q[11], $q[7], hex($flags) & 0x40000000 ? 2 : 1, $date) . "\n";
  }
  last if !$missed || clock_gettime(CLOCK_MONOTONIC) - $from > 0.5;
}
print $out;
