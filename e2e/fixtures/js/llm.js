let total = 0;
function bump(n) {
  total += n;
  document.getElementById('total').textContent = String(total);
}
document.getElementById('bump').onclick = () => bump(2);
