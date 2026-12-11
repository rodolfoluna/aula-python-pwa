import { money, number, quote } from './family-budget';

enum Step {
  Done, Destination, Distance, Efficiency, AvailableFuel, Budget,
  TicketType, TicketQuantity, Payment, Product, CorrectedQuantity,
  Renter, BicycleType, RentalHours,
}

// Keep values within the exact integer and fixed-point formatting range of the preview.
const maxAmount: f64 = 1e15;
const maxQuantity: f64 = 1e12;
const products = ['Café', 'Té', 'Pan'];
let stock: i64[] = [];
let step = Step.Done;
let client: i32 = 0;
let name = '', prompt = '', output = '';
let distance: f64 = 0, liters: f64 = 0, availableFuel: f64 = 0;
let tariff: f64 = 0, tickets: i64 = 0, ticketsSold: i64 = 0;
let discounted: i32 = 0, revenue: f64 = 0, productIndex: i32 = 0;
let inputBytes = new ArrayBuffer(0), response = new ArrayBuffer(0);

function ask(next: Step, question: string): void {
  step = next;
  prompt = question;
}

function say(line: string): void {
  output += line + '\n';
}

function fixed(value: f64): string {
  return money(value).substring(1);
}

function productReport(label: string): void {
  let total: i64 = 0;
  for (let index = 0; index < products.length; index++) {
    const quantity = stock[index];
    say(products[index] + ': ' + quantity.toString() + ' unidades');
    total += quantity;
  }
  say(label + ': ' + total.toString() + ' unidades');
}

function askTicketType(): void {
  ask(Step.TicketType, 'Tipo de boleto del cliente ' + (client + 1).toString() + ' (1 Infantil, 2 General, 3 Adulto mayor):');
}

function showSale(payment: f64): void {
  const subtotal = f64(tickets) * tariff;
  const discount = tickets >= 4 ? subtotal * 0.10 : 0;
  const charge = payment == 2 ? 5 : 0;
  const total = subtotal - discount + charge;
  say('Subtotal: ' + money(subtotal));
  say('Descuento: ' + money(discount));
  say('Cargo: ' + money(charge));
  say('Total: ' + money(total));
  ticketsSold += tickets;
  if (tickets >= 4) discounted++;
  revenue += total;
  if (++client < 3) {
    askTicketType();
  } else {
    say('Boletos vendidos: ' + ticketsSold.toString());
    say('Clientes con descuento: ' + discounted.toString());
    say('Importe recaudado: ' + money(revenue));
    step = Step.Done;
  }
}

function encode(): void {
  const done = step == Step.Done;
  response = String.UTF8.encode('{"output":' + quote(output) + ',"prompt":' + (done ? 'null' : quote(prompt)) + ',"done":' + (done ? 'true' : 'false') + '}');
}

export function init(program: i32): void {
  output = '';
  client = 0;
  ticketsSold = 0;
  discounted = 0;
  revenue = 0;
  stock = [12, 5, 9];

  if (program == 302) ask(Step.Destination, 'Destino:');
  else if (program == 303) askTicketType();
  else if (program == 304) {
    productReport('Total inicial');
    ask(Step.Product, 'Nombre del producto:');
  } else {
    assert(program == 305);
    ask(Step.Renter, 'Nombre del primer cliente:');
  }
  encode();
}

export function allocInput(length: i32): usize {
  assert(length >= 0 && length <= 4000);
  inputBytes = new ArrayBuffer(length);
  return changetype<usize>(inputBytes);
}

export function submit(length: i32): void {
  assert(step != Step.Done && length >= 0 && length <= inputBytes.byteLength);
  const text = String.UTF8.decodeUnsafe(changetype<usize>(inputBytes), length);
  output = '';

  switch (step) {
    case Step.Destination:
      name = text;
      ask(Step.Distance, 'Distancia en kilómetros (entero positivo):');
      break;
    case Step.Distance: {
      const value = number(text, true);
      if (!(value > 0 && value <= Number.MAX_SAFE_INTEGER)) {
        ask(Step.Distance, 'Escribe una distancia en kilómetros como entero positivo:');
        break;
      }
      distance = value;
      ask(Step.Efficiency, 'Rendimiento en km/L (real positivo):');
      break;
    }
    case Step.Efficiency: {
      const value = number(text);
      const required = distance / value;
      if (!(value > 0 && required * 24 <= maxAmount)) {
        ask(Step.Efficiency, 'Escribe un rendimiento positivo que produzca un costo de hasta $10^15:');
        break;
      }
      liters = required;
      ask(Step.AvailableFuel, 'Litros disponibles:');
      break;
    }
    case Step.AvailableFuel: {
      const value = number(text);
      if (!(Math.abs(value) <= maxAmount)) {
        ask(Step.AvailableFuel, 'Escribe los litros disponibles como número con punto decimal:');
        break;
      }
      availableFuel = value;
      ask(Step.Budget, 'Presupuesto para el combustible:');
      break;
    }
    case Step.Budget: {
      const value = number(text);
      if (!(Math.abs(value) <= maxAmount)) {
        ask(Step.Budget, 'Escribe el presupuesto como número con punto decimal:');
        break;
      }
      const cost = liters * 24;
      say('Destino: ' + name);
      say('Litros necesarios: ' + fixed(liters) + ' L');
      say('Costo estimado: ' + money(cost));
      say('Diferencia de combustible: ' + fixed(availableFuel - liters) + ' L');
      say('Diferencia de presupuesto: ' + money(value - cost));
      step = Step.Done;
      break;
    }
    case Step.TicketType: {
      const value = number(text, true);
      if (!(value >= 1 && value <= 3)) {
        ask(Step.TicketType, 'Tipo no válido. Elige 1 Infantil, 2 General o 3 Adulto mayor:');
        break;
      }
      tariff = value == 1 ? 45 : value == 2 ? 70 : 50;
      ask(Step.TicketQuantity, 'Cantidad de boletos (entero mayor que cero):');
      break;
    }
    case Step.TicketQuantity: {
      const value = number(text, true);
      if (!(value > 0 && value <= maxQuantity)) {
        ask(Step.TicketQuantity, 'Escribe una cantidad de boletos válida (entero de 1 a 10^12):');
        break;
      }
      tickets = i64(value);
      ask(Step.Payment, 'Forma de pago (1 efectivo, 2 tarjeta):');
      break;
    }
    case Step.Payment: {
      const value = number(text, true);
      if (value == 1 || value == 2) showSale(value);
      else ask(Step.Payment, 'Forma de pago no válida. Elige 1 efectivo o 2 tarjeta:');
      break;
    }
    case Step.Product:
      productIndex = products.indexOf(text);
      if (productIndex < 0) {
        say('Producto no encontrado');
        step = Step.Done;
      } else {
        say('Cantidad actual de ' + text + ': ' + stock[productIndex].toString() + ' unidades');
        ask(Step.CorrectedQuantity, 'Cantidad corregida (entero no negativo):');
      }
      break;
    case Step.CorrectedQuantity: {
      const value = number(text, true);
      if (!(value >= 0 && value <= Number.MAX_SAFE_INTEGER - 26)) {
        ask(Step.CorrectedQuantity, 'Escribe una cantidad corregida como entero no negativo:');
        break;
      }
      stock[productIndex] = i64(value);
      productReport('Total actualizado');
      step = Step.Done;
      break;
    }
    case Step.Renter:
      name = text;
      ask(Step.BicycleType, 'Tipo de bicicleta (1 urbana, 2 montaña):');
      break;
    case Step.BicycleType: {
      const value = number(text, true);
      if (value != 1 && value != 2) {
        ask(Step.BicycleType, 'Tipo no válido. Elige 1 urbana o 2 montaña:');
        break;
      }
      tariff = value == 1 ? 30 : 45;
      ask(Step.RentalHours, 'Horas de renta (real positivo):');
      break;
    }
    case Step.RentalHours: {
      const value = number(text);
      const amount = value * tariff;
      if (!(value > 0 && amount <= maxAmount)) {
        ask(Step.RentalHours, 'Escribe un número de horas positivo que produzca un total de hasta $10^15:');
        break;
      }
      say('Cliente: ' + name);
      say('Horas: ' + fixed(value) + ' h');
      say('Tarifa: ' + money(tariff) + ' por hora');
      say('Total: ' + money(amount));
      if (++client < 2) ask(Step.Renter, 'Nombre del segundo cliente:');
      else step = Step.Done;
      break;
    }
    default:
      unreachable();
  }
  encode();
}

export function resultPointer(): usize {
  return changetype<usize>(response);
}

export function resultLength(): i32 {
  return response.byteLength;
}
